import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

import { Worker } from 'node:worker_threads'

import type { OpenAgentPluginManifest } from '@shared/ai/openAgentPlugins'

import { resolvePluginFile } from './manifest'

export type PluginHandleStatus = 'running' | 'crashed' | 'error'

export interface PluginHandleEvents {
  readonly onLog: (message: string) => void
  readonly onCrash: (message: string) => void
}

export interface PluginHandle {
  readonly status: PluginHandleStatus
  readonly lastError?: string
  start(): Promise<void>
  invokeTool(name: string, input: unknown): Promise<unknown>
  runWorkflow(event: string, payload: unknown): Promise<unknown>
  stop(): Promise<void>
}

const DEFAULT_INVOKE_TIMEOUT_MS = 10_000
const WORKFLOW_TIMEOUT_MS = 4_000

/**
 * Worker source executed with `eval: true`. It only imports the plugin entry and
 * forwards messages over the parent port, so a plugin crash can never touch the
 * main process directly.
 */
const JS_WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads')
const { pathToFileURL } = require('node:url')
const tools = new Map()
const workflows = new Map()

function log(message) {
  const text = typeof message === 'string' ? message : (() => { try { return JSON.stringify(message) } catch { return String(message) } })()
  parentPort.postMessage({ type: 'log', message: text })
}

function registerTool(definition) {
  if (!definition || typeof definition.name !== 'string' || typeof definition.handler !== 'function') {
    throw new Error('registerTool 需要 { name, handler }')
  }
  tools.set(definition.name, definition.handler)
}

function registerWorkflow(event, handler) {
  if (typeof event !== 'string' || typeof handler !== 'function') {
    throw new Error('registerWorkflow 需要 (event, handler)')
  }
  workflows.set(event, handler)
}

const ready = (async () => {
  try {
    const entryUrl = pathToFileURL(workerData.entry).href
    const mod = await import(entryUrl + '?v=' + Date.now())
    if (typeof mod.activate === 'function') {
      await mod.activate({ pluginId: workerData.pluginId, log, registerTool, registerWorkflow })
    }
    for (const [name, handler] of Object.entries(mod.tools || {})) {
      registerTool({ name, handler })
    }
    for (const [event, handler] of Object.entries(mod.workflows || {})) {
      registerWorkflow(event, handler)
    }
    parentPort.postMessage({ type: 'ready', tools: Array.from(tools.keys()) })
  } catch (error) {
    parentPort.postMessage({ type: 'startup-error', message: error && error.stack ? String(error.stack) : String(error) })
  }
})()

parentPort.on('message', (message) => {
  if (!message || typeof message !== 'object') return
  if (message.type === 'shutdown') {
    parentPort.close()
    process.exit(0)
  }
  if (message.type === 'invoke') {
    void (async () => {
      try {
        await ready
        const handler = tools.get(message.name)
        if (!handler) throw new Error('插件未注册工具：' + message.name)
        const result = await handler(message.input)
        parentPort.postMessage({ type: 'response', id: message.id, ok: true, result })
      } catch (error) {
        parentPort.postMessage({ type: 'response', id: message.id, ok: false, error: error && error.message ? String(error.message) : String(error) })
      }
    })()
    return
  }
  if (message.type === 'workflow') {
    void (async () => {
      try {
        await ready
        const handler = workflows.get(message.event)
        if (!handler) {
          parentPort.postMessage({ type: 'workflow-response', id: message.id, ok: true, skipped: true })
          return
        }
        const result = await handler(message.payload)
        parentPort.postMessage({ type: 'workflow-response', id: message.id, ok: true, result })
      } catch (error) {
        parentPort.postMessage({ type: 'workflow-response', id: message.id, ok: false, error: error && error.message ? String(error.message) : String(error) })
      }
    })()
  }
})
`

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

class JsPluginHandle implements PluginHandle {
  private worker: Worker | null = null
  private currentStatus: PluginHandleStatus = 'running'
  private currentError: string | undefined
  private startResolver: { resolve: () => void; reject: (error: Error) => void } | null = null
  private readonly pending = new Map<number, PendingRequest>()
  private nextId = 1

  constructor(
    private readonly pluginId: string,
    private readonly entryPath: string,
    private readonly events: PluginHandleEvents
  ) {}

  get status(): PluginHandleStatus {
    return this.currentStatus
  }

  get lastError(): string | undefined {
    return this.currentError
  }

  start(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.startResolver = { resolve, reject }
      const worker = new Worker(JS_WORKER_SOURCE, {
        eval: true,
        workerData: { pluginId: this.pluginId, entry: this.entryPath },
        stdout: false,
        stderr: false
      })
      this.worker = worker
      worker.on('message', (message: unknown) => this.onMessage(message))
      worker.on('error', (error) => {
        this.currentStatus = 'crashed'
        this.currentError = `插件工作线程出错：${error.message}`
        this.events.onLog(this.currentError)
        this.rejectAll(new Error(this.currentError))
        this.settleStart(new Error(this.currentError))
        this.events.onCrash(this.currentError)
      })
      worker.on('exit', (code) => {
        const wasStarting = this.startResolver !== null
        const intentionalStop = this.worker !== worker
        if (!intentionalStop && this.currentStatus === 'running') {
          this.currentStatus = 'crashed'
          this.currentError =
            code === 0 ? '插件工作线程提前退出' : `插件工作线程异常退出（code ${code}）`
          this.events.onLog(this.currentError)
        }
        if (wasStarting) {
          const error = new Error(this.currentError ?? `插件工作线程退出（code ${code}）`)
          this.settleStart(error)
        }
        if (!intentionalStop && this.currentStatus === 'crashed') {
          const error = new Error(this.currentError ?? '插件已退出')
          this.rejectAll(error)
          this.events.onCrash(this.currentError ?? '插件已退出')
        }
      })
    })
  }

  private settleStart(error?: Error): void {
    const resolver = this.startResolver
    this.startResolver = null
    if (!resolver) return
    if (error) resolver.reject(error)
    else resolver.resolve()
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  private onMessage(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return
    const message = raw as {
      type?: string
      id?: number
      ok?: boolean
      result?: unknown
      error?: string
      message?: string
      skipped?: boolean
    }
    if (message.type === 'log') {
      this.events.onLog(message.message ?? '')
      return
    }
    if (message.type === 'ready') {
      this.settleStart()
      return
    }
    if (message.type === 'startup-error') {
      const error = new Error(message.message ?? '插件启动失败')
      this.currentStatus = 'error'
      this.currentError = error.message
      this.events.onLog(`启动失败：${error.message}`)
      this.settleStart(error)
      return
    }
    if (message.type === 'response' || message.type === 'workflow-response') {
      if (typeof message.id !== 'number') return
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.ok) pending.resolve(message.skipped ? undefined : message.result)
      else pending.reject(new Error(message.error ?? '插件调用失败'))
    }
  }

  private request<T>(payload: Record<string, unknown>, timeoutMs: number): Promise<T> {
    if (this.currentStatus !== 'running' || !this.worker) {
      return Promise.reject(new Error(this.currentError ?? '插件未运行'))
    }
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`插件调用超时（${timeoutMs}ms）`))
      }, timeoutMs)
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
      this.worker!.postMessage({ ...payload, id })
    })
  }

  invokeTool(name: string, input: unknown): Promise<unknown> {
    return this.request({ type: 'invoke', name, input }, DEFAULT_INVOKE_TIMEOUT_MS)
  }

  runWorkflow(event: string, payload: unknown): Promise<unknown> {
    return this.request({ type: 'workflow', event, payload }, WORKFLOW_TIMEOUT_MS)
  }

  async stop(): Promise<void> {
    const worker = this.worker
    this.worker = null
    this.rejectAll(new Error('插件已停用'))
    if (this.startResolver) this.settleStart(new Error('插件在启动过程中被停用'))
    if (!worker) return
    try {
      worker.postMessage({ type: 'shutdown' })
    } catch {
      // worker already gone
    }
    await Promise.race([worker.terminate(), new Promise<void>((resolve) => setTimeout(resolve, 1500))])
  }
}

class CliPluginHandle implements PluginHandle {
  private child: ChildProcessWithoutNullStreams | null = null
  private currentStatus: PluginHandleStatus = 'running'
  private currentError: string | undefined
  private readonly pending = new Map<number, PendingRequest>()
  private nextId = 1
  private lineReader: readline.Interface | null = null
  private stopping = false

  constructor(
    private readonly pluginId: string,
    private readonly pluginDir: string,
    private readonly manifest: OpenAgentPluginManifest,
    private readonly events: PluginHandleEvents
  ) {}

  get status(): PluginHandleStatus {
    return this.currentStatus
  }

  get lastError(): string | undefined {
    return this.currentError
  }

  private spawnCommand(): { command: string; args: string[]; env: NodeJS.ProcessEnv } {
    const entry = resolvePluginFile(this.pluginDir, this.manifest.entry ?? '', 'entry')
    if (this.manifest.command) {
      return {
        command: this.manifest.command,
        args: [...(this.manifest.args ?? []), entry],
        env: process.env
      }
    }
    return {
      command: process.execPath,
      args: [entry, ...(this.manifest.args ?? [])],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    }
  }

  async start(): Promise<void> {
    const { command, args, env } = this.spawnCommand()
    const child = spawn(command, args, {
      cwd: this.pluginDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.child = child
    this.lineReader = readline.createInterface({ input: child.stdout })
    this.lineReader.on('line', (line) => this.onLine(line))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      const text = chunk.trim()
      if (text) this.events.onLog(`[stderr] ${text.slice(0, 2000)}`)
    })
    child.on('error', (error) => {
      this.currentStatus = 'error'
      this.currentError = `CLI 插件启动失败：${error.message}`
      this.events.onLog(this.currentError)
      this.rejectAll(new Error(this.currentError))
      this.events.onCrash(this.currentError)
    })
    child.on('exit', (code, signal) => {
      this.lineReader?.close()
      this.lineReader = null
      if (this.stopping) return
      this.currentStatus = 'crashed'
      this.currentError = `CLI 插件进程异常退出（code ${code ?? 'null'}${signal ? `, signal ${signal}` : ''}）`
      this.events.onLog(this.currentError)
      this.rejectAll(new Error(this.currentError))
      this.events.onCrash(this.currentError)
    })
    try {
      await this.rpc('initialize', { protocolVersion: 1, pluginId: this.pluginId }, 5000)
      const listed = (await this.rpc('tools/list', {}, 5000)) as { tools?: unknown } | undefined
      if (listed && Array.isArray(listed.tools)) {
        const names = new Set(
          listed.tools
            .map((item) => (item && typeof item === 'object' ? (item as { name?: unknown }).name : undefined))
            .filter((name): name is string => typeof name === 'string')
        )
        for (const tool of this.manifest.tools ?? []) {
          if (!names.has(tool.name)) throw new Error(`CLI 插件未提供清单声明的工具：${tool.name}`)
        }
      }
    } catch (error) {
      this.currentStatus = 'error'
      this.currentError = (error as Error).message
      await this.stop()
      throw error
    }
  }

  private onLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let message: { id?: number; result?: unknown; error?: { message?: string } }
    try {
      message = JSON.parse(trimmed) as typeof message
    } catch {
      this.events.onLog(`[stdout] ${trimmed.slice(0, 2000)}`)
      return
    }
    if (typeof message.id !== 'number') return
    const pending = this.pending.get(message.id)
    if (!pending) return
    this.pending.delete(message.id)
    clearTimeout(pending.timer)
    if (message.error) pending.reject(new Error(message.error.message ?? 'CLI 插件返回错误'))
    else pending.resolve(message.result)
  }

  private rpc(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const child = this.child
    if (!child || this.currentStatus !== 'running') {
      return Promise.reject(new Error(this.currentError ?? 'CLI 插件未运行'))
    }
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CLI 插件调用超时（${timeoutMs}ms）`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`, (error) => {
        if (error) {
          this.pending.delete(id)
          clearTimeout(timer)
          reject(error)
        }
      })
    })
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  invokeTool(name: string, input: unknown): Promise<unknown> {
    return this.rpc('tools/call', { name, arguments: input ?? {} }, DEFAULT_INVOKE_TIMEOUT_MS)
  }

  runWorkflow(event: string, payload: unknown): Promise<unknown> {
    return this.rpc('workflow/run', { event, payload }, WORKFLOW_TIMEOUT_MS)
  }

  async stop(): Promise<void> {
    this.stopping = true
    const child = this.child
    this.child = null
    this.rejectAll(new Error('插件已停用'))
    if (!child) {
      this.lineReader?.close()
      this.lineReader = null
      return
    }
    try {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: this.nextId++, method: 'shutdown', params: {} })}\n`)
    } catch {
      // already closed
    }
    if (child.exitCode === null) {
      try {
        child.stdin.end()
      } catch {
        // ignore
      }
      const exited = new Promise<void>((resolve) => {
        child.once('exit', () => resolve())
        setTimeout(resolve, 500)
      })
      await exited
    }
    if (child.exitCode === null) {
      try {
        child.kill()
      } catch {
        // ignore
      }
      await Promise.race([
        new Promise<void>((resolve) => child.once('exit', () => resolve())),
        new Promise<void>((resolve) => setTimeout(resolve, 1500))
      ])
    }
  }
}

export function createPluginHandle(
  pluginDir: string,
  manifest: OpenAgentPluginManifest,
  events: PluginHandleEvents
): PluginHandle {
  if (manifest.kind !== 'tool' || !manifest.entry) throw new Error('该插件不是可执行工具插件')
  if (manifest.runtime === 'cli') return new CliPluginHandle(manifest.id, pluginDir, manifest, events)
  const entryPath = resolvePluginFile(pluginDir, manifest.entry, 'entry')
  if (!fs.existsSync(path.dirname(entryPath))) throw new Error('插件入口目录不存在')
  return new JsPluginHandle(manifest.id, entryPath, events)
}