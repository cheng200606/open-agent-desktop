/**
 * OpenAgent local developer plugin runtime.
 *
 * - Third-party plugins are never loaded by default; developer mode must be
 *   explicitly enabled and each plugin enabled individually.
 * - JS/TS tool plugins run in an isolated worker thread; CLI tool plugins run
 *   as child processes speaking newline-delimited JSON-RPC over stdio.
 * - UI and theme plugins are sandboxed iframes served as static HTML; they get
 *   no Node/Electron access and can only call the narrow tool bridge.
 */
import fs from 'node:fs'
import path from 'node:path'

import { application } from '@application'
import { emitPluginLifecycle as emitPluginLifecycleFromRuntime, syncPluginCapabilities } from '@main/ai/core'
import {
  OPENAGENT_PLUGIN_RISK_NOTICE,
  type OpenAgentPluginLogs,
  type OpenAgentPluginManifest,
  type OpenAgentPluginStatus,
  type OpenAgentPluginToolDescriptor,
  type OpenAgentPluginToolResult,
  type OpenAgentTaskToolDescriptor,
  type OpenAgentPluginUiBundle,
  type OpenAgentPluginView,
  type OpenAgentPluginsInfo
} from '@shared/ai/openAgentPlugins'

import { copyPluginIntoStore, loadPluginManifest, PLUGIN_MANIFEST_FILENAME, resolvePluginFile } from './manifest'
import { createPluginHandle, type PluginHandle } from './pluginHandles'

export interface PluginRuntimeObserver {
  readonly onLoaded?: (plugin: { readonly id: string; readonly kind: string }) => void
  readonly onUnloaded?: (plugin: { readonly id: string; readonly kind: string; readonly reason?: string }) => void
}

const STATE_FILENAME = 'plugins-state.json'
const PLUGINS_DIRNAME = 'plugins'
const MAX_LOG_LINES = 200
const MAX_UI_BYTES = 1024 * 1024

interface StoredPluginState {
  enabled: boolean
  installedAt: string
}

interface StoredState {
  version: 1
  developerMode: boolean
  plugins: Record<string, StoredPluginState>
}

interface PluginRecord {
  readonly id: string
  readonly dir: string
  manifest: OpenAgentPluginManifest | null
  installedAt: string
  enabled: boolean
  handle: PluginHandle | null
  status: OpenAgentPluginStatus
  lastError?: string
  loadError?: string
}

export interface OpenAgentPluginRuntimeOptions {
  readonly baseDir: string
  readonly now?: () => string
}

function emptyState(): StoredState {
  return { version: 1, developerMode: false, plugins: {} }
}

function normalizeState(raw: unknown): StoredState {
  if (!raw || typeof raw !== 'object') return emptyState()
  const record = raw as Partial<StoredState>
  const plugins: Record<string, StoredPluginState> = {}
  if (record.plugins && typeof record.plugins === 'object') {
    for (const [id, value] of Object.entries(record.plugins)) {
      if (!value || typeof value !== 'object') continue
      const entry = value as Partial<StoredPluginState>
      plugins[id] = {
        enabled: entry.enabled === true,
        installedAt: typeof entry.installedAt === 'string' ? entry.installedAt : new Date(0).toISOString()
      }
    }
  }
  return { version: 1, developerMode: record.developerMode === true, plugins }
}

export class OpenAgentPluginRuntime {
  private readonly baseDir: string
  private readonly pluginsDir: string
  private readonly statePath: string
  private readonly now: () => string
  private state: StoredState
  private readonly records = new Map<string, PluginRecord>()
  private readonly logs = new Map<string, string[]>()
  private initialized = false
  private loadingPromise: Promise<void> | null = null
  private readonly observers = new Set<PluginRuntimeObserver>()

  constructor(options: OpenAgentPluginRuntimeOptions) {
    this.baseDir = path.resolve(options.baseDir)
    this.pluginsDir = path.join(this.baseDir, PLUGINS_DIRNAME)
    this.statePath = path.join(this.baseDir, STATE_FILENAME)
    this.now = options.now ?? (() => new Date().toISOString())
    this.state = this.readState()
  }

  /** Subscribe to plugin lifecycle transitions. Returns an unsubscribe function. */
  addObserver(observer: PluginRuntimeObserver): () => void {
    this.observers.add(observer)
    return () => {
      this.observers.delete(observer)
    }
  }

  private notifyLoaded(record: PluginRecord): void {
    for (const observer of this.observers) {
      try {
        observer.onLoaded?.({ id: record.id, kind: record.manifest?.kind ?? 'tool' })
      } catch {
        // Observers must never break plugin lifecycle.
      }
    }
  }

  private notifyUnloaded(record: PluginRecord, reason?: string): void {
    for (const observer of this.observers) {
      try {
        observer.onUnloaded?.({
          id: record.id,
          kind: record.manifest?.kind ?? 'tool',
          ...(reason ? { reason } : {})
        })
      } catch {
        // Observers must never break plugin lifecycle.
      }
    }
  }

  private readState(): StoredState {
    try {
      return normalizeState(JSON.parse(fs.readFileSync(this.statePath, 'utf8')))
    } catch {
      return emptyState()
    }
  }

  private persist(): void {
    fs.mkdirSync(this.baseDir, { recursive: true })
    const temp = `${this.statePath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(temp, JSON.stringify(this.state, null, 2), 'utf8')
    fs.renameSync(temp, this.statePath)
  }

  private addLog(id: string, message: string): void {
    const text = String(message ?? '').slice(0, 4000)
    if (!text) return
    const lines = this.logs.get(id) ?? []
    lines.push(`[${new Date().toISOString()}] ${text}`)
    while (lines.length > MAX_LOG_LINES) lines.shift()
    this.logs.set(id, lines)
  }

  /** Re-scans the plugin store and loads previously enabled plugins (only in developer mode). */
  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return
    if (this.loadingPromise) return this.loadingPromise
    this.loadingPromise = (async () => {
      this.scanStore()
      if (this.state.developerMode) await this.loadEnabled()
      this.initialized = true
    })()
    try {
      await this.loadingPromise
    } finally {
      this.loadingPromise = null
    }
  }

  private scanStore(): void {
    fs.mkdirSync(this.pluginsDir, { recursive: true })
    const directoryIds = fs
      .readdirSync(this.pluginsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)

    let stateChanged = false
    for (const id of Object.keys(this.state.plugins)) {
      if (!directoryIds.includes(id)) {
        const existing = this.records.get(id)
        if (existing?.handle) void existing.handle.stop()
        this.records.delete(id)
        this.logs.delete(id)
        delete this.state.plugins[id]
        stateChanged = true
      }
    }

    for (const id of directoryIds) {
      const dir = path.join(this.pluginsDir, id)
      if (!this.records.has(id)) {
        const stat = fs.statSync(dir)
        const stored = this.state.plugins[id]
        if (!stored) {
          this.state.plugins[id] = { enabled: false, installedAt: stat.mtime.toISOString() }
          stateChanged = true
        }
        const record: PluginRecord = {
          id,
          dir,
          manifest: null,
          installedAt: stored?.installedAt ?? stat.mtime.toISOString(),
          enabled: stored?.enabled === true,
          handle: null,
          status: 'stopped'
        }
        try {
          const manifest = loadPluginManifest(dir)
          if (manifest.id !== id) throw new Error(`清单 id（${manifest.id}）与安装目录（${id}）不一致`)
          record.manifest = manifest
        } catch (error) {
          record.loadError = (error as Error).message
          record.status = 'error'
          record.lastError = record.loadError
          record.enabled = false
        }
        this.records.set(id, record)
      } else {
        const record = this.records.get(id)!
        record.enabled = this.state.plugins[id]?.enabled === true
      }
    }
    if (stateChanged) this.persist()
  }

  private async loadEnabled(): Promise<void> {
    for (const record of this.records.values()) {
      if (!record.enabled || record.handle) continue
      if (!record.manifest) continue
      if (record.status === 'error' || record.status === 'crashed') continue
      await this.startRecord(record)
    }
  }

  private async startRecord(record: PluginRecord): Promise<void> {
    const manifest = record.manifest
    if (!manifest) return
    if (manifest.kind !== 'tool') {
      record.status = 'running'
      record.lastError = undefined
      return
    }
    record.status = 'starting'
    record.lastError = undefined
    const handle = createPluginHandle(record.dir, manifest, {
      onLog: (message) => this.addLog(record.id, message),
      onCrash: (message) => {
        if (record.handle !== handle) return
        record.status = 'crashed'
        record.lastError = message
      }
    })
    record.handle = handle
    try {
      await handle.start()
      if (record.handle !== handle) {
        await handle.stop()
        return
      }
      record.status = handle.status
      record.lastError = handle.lastError
      this.addLog(record.id, `插件已启动（${manifest.runtime}）`)
      this.notifyLoaded(record)
    } catch (error) {
      if (record.handle === handle) {
        record.status = handle.status === 'running' ? 'error' : handle.status
        record.lastError = (error as Error).message
      }
      await handle.stop().catch(() => undefined)
      if (record.handle === handle) record.handle = null
      this.addLog(record.id, `启动失败：${(error as Error).message}`)
    }
  }

  private async stopRecord(record: PluginRecord): Promise<void> {
    const handle = record.handle
    record.handle = null
    const wasActive = handle != null || record.status === 'running' || record.status === 'starting'
    if (handle) {
      await handle.stop().catch(() => undefined)
      this.addLog(record.id, '插件已停用')
    }
    record.status = 'stopped'
    record.lastError = undefined
    if (wasActive) this.notifyUnloaded(record, 'disabled')
  }

  private viewOf(record: PluginRecord): OpenAgentPluginView {
    const manifest = record.manifest
    const tools: readonly OpenAgentPluginToolDescriptor[] = manifest?.tools ?? []
    return {
      id: record.id,
      name: manifest?.name ?? record.id,
      version: manifest?.version ?? '?',
      description: manifest?.description ?? record.loadError ?? '',
      kind: manifest?.kind ?? 'tool',
      ...(manifest?.runtime ? { runtime: manifest.runtime } : {}),
      tools,
      triggers: manifest?.triggers ?? [],
      ...(manifest?.ui ? { uiTitle: manifest.ui.title } : {}),
      ...(manifest?.theme ? { uiTitle: manifest.theme.title } : {}),
      enabled: record.enabled,
      status: record.loadError ? 'error' : (record.handle?.status ?? record.status),
      ...((record.lastError ?? record.loadError) ? { lastError: record.lastError ?? record.loadError } : {}),
      installedAt: record.installedAt
    }
  }

  async getInfo(): Promise<OpenAgentPluginsInfo> {
    await this.ensureInitialized()
    return {
      developerMode: this.state.developerMode,
      riskNotice: OPENAGENT_PLUGIN_RISK_NOTICE,
      plugins: [...this.records.values()]
        .map((record) => this.viewOf(record))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    }
  }

  async setDeveloperMode(enabled: boolean): Promise<OpenAgentPluginsInfo> {
    await this.ensureInitialized()
    if (enabled) {
      this.state.developerMode = true
      this.persist()
      await this.loadEnabled()
      const info = await this.getInfo()
      void syncPluginCapabilities(this)
      return info
    }
    // Turning developer mode off is the "disable everything" switch: stop processes and clear enabled flags.
    for (const record of this.records.values()) {
      if (record.handle) {
        await this.stopRecord(record)
      } else {
        record.status = 'stopped'
        record.lastError = undefined
      }
      if (record.enabled) {
        record.enabled = false
        this.state.plugins[record.id] = {
          ...(this.state.plugins[record.id] ?? { installedAt: record.installedAt }),
          enabled: false
        }
      }
    }
    this.state.developerMode = false
    this.persist()
    const info = await this.getInfo()
    void syncPluginCapabilities(this)
    return info
  }

  async install(sourceDir: string): Promise<OpenAgentPluginsInfo> {
    await this.ensureInitialized()
    if (!this.state.developerMode) throw new Error('请先打开开发者模式并确认风险提示，再安装本地插件')
    if (!sourceDir?.trim()) throw new Error('请选择本地插件文件夹')
    const source = path.resolve(sourceDir.trim())
    if (!fs.existsSync(source) || !fs.statSync(source).isDirectory()) throw new Error('插件文件夹不存在')
    const manifest = loadPluginManifest(source)
    const existing = this.records.get(manifest.id)
    if (existing?.handle) await this.stopRecord(existing)
    if (existing) this.records.delete(manifest.id)
    const targetDir = path.join(this.pluginsDir, manifest.id)
    copyPluginIntoStore(source, targetDir)
    const installedAt = this.now()
    const record: PluginRecord = {
      id: manifest.id,
      dir: targetDir,
      manifest: loadPluginManifest(targetDir),
      installedAt,
      enabled: false,
      handle: null,
      status: 'stopped'
    }
    this.records.set(manifest.id, record)
    this.logs.set(manifest.id, [])
    this.addLog(manifest.id, `已从本地文件夹安装：${source}`)
    this.state.plugins[manifest.id] = { enabled: false, installedAt }
    this.persist()
    const info = await this.getInfo()
    void syncPluginCapabilities(this)
    return info
  }

  async uninstall(id: string): Promise<OpenAgentPluginsInfo> {
    await this.ensureInitialized()
    const record = this.records.get(id)
    if (!record) throw new Error('插件不存在')
    await this.stopRecord(record)
    this.records.delete(id)
    delete this.state.plugins[id]
    this.logs.delete(id)
    fs.rmSync(record.dir, { recursive: true, force: true })
    this.persist()
    this.notifyUnloaded(record, 'uninstalled')
    const info = await this.getInfo()
    void syncPluginCapabilities(this)
    return info
  }

  async setEnabled(id: string, enabled: boolean): Promise<OpenAgentPluginsInfo> {
    await this.ensureInitialized()
    const record = this.records.get(id)
    if (!record) throw new Error('插件不存在')
    if (enabled && !this.state.developerMode) throw new Error('开发者模式未打开，不能启用第三方插件')
    if (record.loadError && enabled) throw new Error(record.loadError)
    if (enabled) {
      record.enabled = true
      record.status = 'stopped'
      record.lastError = undefined
      this.state.plugins[id] = { enabled: true, installedAt: record.installedAt }
      this.persist()
      await this.startRecord(record)
    } else {
      await this.stopRecord(record)
      record.enabled = false
      this.state.plugins[id] = { enabled: false, installedAt: record.installedAt }
      this.persist()
    }
    const info = await this.getInfo()
    void syncPluginCapabilities(this)
    return info
  }

  async getLogs(id: string): Promise<OpenAgentPluginLogs> {
    await this.ensureInitialized()
    if (!this.records.has(id)) throw new Error('插件不存在')
    return { pluginId: id, lines: [...(this.logs.get(id) ?? [])] }
  }

  /**
   * Returns only explicitly task-enabled, read-only tools. The public name is
   * namespaced so two plugins cannot silently shadow each other or built-ins.
   */
  async listTaskTools(): Promise<readonly OpenAgentTaskToolDescriptor[]> {
    const info = await this.getInfo()
    if (!info.developerMode) return []
    const tools: OpenAgentTaskToolDescriptor[] = []
    const publicNames = new Set<string>()
    for (const plugin of info.plugins) {
      if (!plugin.enabled || plugin.kind !== 'tool') continue
      for (const tool of plugin.tools) {
        if (tool.taskCallable !== true || tool.readOnly !== true) continue
        const publicName = `openagent_${plugin.id.replaceAll('-', '_')}_${tool.name.replaceAll('-', '_')}`.toLowerCase()
        if (publicNames.has(publicName)) throw new Error(`插件任务工具名称冲突：${publicName}`)
        publicNames.add(publicName)
        tools.push({
          name: publicName,
          pluginId: plugin.id,
          toolName: tool.name,
          description: tool.description || `${plugin.name}：${tool.name}`,
          inputSchema: tool.inputSchema ?? { type: 'object', properties: {}, additionalProperties: false }
        })
      }
    }
    return tools
  }

  /** Resolves the public name again on every call so disable/uninstall takes effect immediately. */
  async invokeTaskTool(publicName: string, input: unknown): Promise<OpenAgentPluginToolResult> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, error: '插件工具参数必须是 JSON 对象' }
    }
    try {
      const encoded = JSON.stringify(input)
      if (encoded.length > 64 * 1024) return { ok: false, error: '插件工具参数超过 64 KiB 限制' }
    } catch {
      return { ok: false, error: '插件工具参数不是可序列化的 JSON' }
    }
    const descriptor = (await this.listTaskTools()).find((tool) => tool.name === publicName)
    if (!descriptor) return { ok: false, error: '工具未开放给当前任务' }
    return this.invokeTool(descriptor.pluginId, descriptor.toolName, input)
  }

  async invokeTool(pluginId: string, toolName: string, input: unknown): Promise<OpenAgentPluginToolResult> {
    try {
      await this.ensureInitialized()
      if (!this.state.developerMode) return { ok: false, error: '开发者模式未打开，第三方插件未加载' }
      const record = this.records.get(pluginId)
      if (!record?.manifest) return { ok: false, error: '插件不存在或清单无效' }
      if (!record.enabled) return { ok: false, error: '插件未启用' }
      if (record.manifest.kind !== 'tool') return { ok: false, error: '该插件不提供工具' }
      if (!(record.manifest.tools ?? []).some((tool) => tool.name === toolName)) {
        return { ok: false, error: `插件未声明工具：${toolName}` }
      }
      if (!record.handle) await this.startRecord(record)
      if (!record.handle || record.handle.status !== 'running') {
        return { ok: false, error: record.lastError ?? '插件进程未运行' }
      }
      const result = await record.handle.invokeTool(toolName, input ?? {})
      return { ok: true, result }
    } catch (error) {
      this.addLog(pluginId, `调用工具 ${toolName} 失败：${(error as Error).message}`)
      return { ok: false, error: (error as Error).message }
    }
  }

  async getUiHtml(pluginId: string): Promise<OpenAgentPluginUiBundle> {
    await this.ensureInitialized()
    if (!this.state.developerMode) throw new Error('开发者模式未打开，第三方插件未加载')
    const record = this.records.get(pluginId)
    if (!record?.manifest) throw new Error('插件不存在或清单无效')
    if (!record.enabled) throw new Error('插件未启用')
    const manifest = record.manifest
    const block = manifest.kind === 'ui' ? manifest.ui : manifest.kind === 'theme' ? manifest.theme : undefined
    if (!block) throw new Error('该插件没有 UI 资源')
    const file = resolvePluginFile(record.dir, block.file, manifest.kind === 'ui' ? 'ui.file' : 'theme.file')
    const stat = fs.statSync(file)
    if (stat.size > MAX_UI_BYTES) throw new Error('插件 UI 文件过大')
    return { pluginId, title: block.title, html: fs.readFileSync(file, 'utf8') }
  }

  /** Fires a workflow trigger to enabled plugins. Never throws; errors are logged per plugin. */
  async emitWorkflow(event: string, payload: unknown): Promise<void> {
    try {
      await this.ensureInitialized()
      if (!this.state.developerMode) return
      for (const record of this.records.values()) {
        const manifest = record.manifest
        if (!record.enabled || !manifest || !(manifest.triggers ?? []).includes(event)) continue
        if (!record.handle) await this.startRecord(record)
        const handle = record.handle
        if (!handle || handle.status !== 'running') continue
        try {
          await handle.runWorkflow(event, payload)
          this.addLog(record.id, `已处理工作流事件 ${event}`)
        } catch (error) {
          this.addLog(record.id, `工作流事件 ${event} 处理失败：${(error as Error).message}`)
        }
      }
    } catch (error) {
      this.addLog('runtime', `分发 ${event} 失败：${(error as Error).message}`)
    }
  }

  /** Stops every worker/CLI process; safe to call on app quit and in tests. */
  async stopAll(): Promise<void> {
    for (const record of this.records.values()) {
      if (record.handle) await this.stopRecord(record)
    }
  }
}

let singleton: OpenAgentPluginRuntime | null = null

function attachCorePluginObservers(runtime: OpenAgentPluginRuntime): OpenAgentPluginRuntime {
  runtime.addObserver({
    onLoaded: ({ id, kind }) => emitPluginLifecycleFromRuntime('plugin.loaded', id, kind),
    onUnloaded: ({ id, kind }) => emitPluginLifecycleFromRuntime('plugin.unloaded', id, kind)
  })
  return runtime
}

export function getOpenAgentPluginRuntime(): OpenAgentPluginRuntime {
  if (!singleton) {
    singleton = attachCorePluginObservers(
      new OpenAgentPluginRuntime({
        baseDir: path.join(application.getPath('app.userdata'), 'OpenAgentPlugins')
      })
    )
  }
  return singleton
}

export const PLUGIN_STORE_MANIFEST = PLUGIN_MANIFEST_FILENAME
