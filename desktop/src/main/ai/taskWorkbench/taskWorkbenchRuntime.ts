import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

import { safeStorage } from 'electron'

import { application } from '@application'
import { loggerService } from '@logger'
import { createTaskCoreEventObserver } from '@main/ai/core'
import { isTaskWorkbenchEnabled } from '@shared/ai/taskWorkbench'
import type {
  TaskWorkbenchConfigInput,
  TaskWorkbenchConnectionTestInput,
  TaskWorkbenchConnectionTestResult,
  TaskWorkbenchHermesConfig,
  TaskWorkbenchHermesStatus,
  TaskWorkbenchInfo,
  TaskWorkbenchIsolationStatus
} from '@shared/ipc/schemas/taskWorkbench'

import { getOpenAgentPluginRuntime } from '../plugins/pluginRuntime'
import {
  TaskAcpBridge,
  type RuntimeTurnEvent,
  type StartSessionInput,
  type TaskAcpSession,
  type TaskAcpTransport
} from '../runtime/acp/taskAcpBridge'
import { expectedReportLines } from './reportValidator'
import { TaskEventStore } from './taskEventStore'
import {
  normalizeGatewayUrl,
  normalizeWslDistro,
  normalizeWslWorkspaceRoot,
  TaskWorkbenchConfigStore,
  type ResolvedHermesSettings
} from './taskWorkbenchConfig'
import { TaskWorkbenchOrchestrator } from './taskWorkbenchService'
import { prepareReportTemplate } from './workspaceMemory'
import { findRelayPython, startGatewayRelay } from './wslGatewayRelay'
import {
  cleanupOrphanedSandboxes,
  detectWslHermes,
  getWslHostIp,
  probeUrlFromWsl,
  runIsolationProbe
} from './wslHermesSandbox'
import { WslHermesTaskTransport } from './wslHermesTransport'

const logger = loggerService.withContext('TaskWorkbenchRuntime')

const REPLAY_OUTPUT_NAME = 'report.md'

/**
 * Deterministic in-process stand-in for an LLM session.
 *
 * It never touches the network and never writes outside the staged workspace: the draft it
 * returns is produced purely from the staged Markdown inputs, exactly like the golden
 * replay fixture in T01/T07. It exists so the formal UI, IPC and orchestrator can be
 * exercised end-to-end before an executor's filesystem confinement has been verified.
 */
class ReplayTaskTransport implements TaskAcpTransport {
  async startSession(input: StartSessionInput): Promise<TaskAcpSession> {
    const sessionId = `replay-${Date.now().toString(36)}`
    let cancelled = false
    return {
      sessionId,
      async sendTurn(_prompt, onEvent: (event: RuntimeTurnEvent) => void) {
        onEvent({ kind: 'session', summary: `回放会话已就绪（${input.runtime}/${input.model}）` })
        onEvent({ kind: 'status', summary: '读取暂存的 Markdown 输入' })
        const stagedInputsDir = path.join(input.cwd, 'inputs')
        const inputsDir = fs.existsSync(stagedInputsDir) ? stagedInputsDir : input.cwd
        const files = fs
          .readdirSync(inputsDir)
          .filter((name) => name.toLowerCase().endsWith('.md') && name.toLowerCase() !== REPLAY_OUTPUT_NAME)
          .sort((a, b) => a.localeCompare(b, 'en'))
        const sources = files.map((name) => ({
          name,
          content: fs.readFileSync(path.join(inputsDir, name), 'utf8')
        }))
        for (const source of sources) {
          onEvent({
            kind: 'tool',
            summary: `读取 ${source.name}`,
            tool: { name: 'read_file', status: 'completed' }
          })
        }
        if (cancelled) return {}
        const lines = expectedReportLines(sources)
        onEvent({ kind: 'message', summary: `已生成 ${lines.length} 条未完成事项` })
        onEvent({
          kind: 'tool',
          summary: `写入 ${REPLAY_OUTPUT_NAME} 草稿`,
          tool: { name: 'write_file', status: 'completed' }
        })
        return { draft: lines.length > 0 ? `${lines.join('\n')}\n` : '' }
      },
      async cancel() {
        cancelled = true
      },
      async close() {
        cancelled = true
      }
    }
  }
}

function replayRequested(env: Record<string, string | undefined>): boolean {
  const raw = env.CS_TASK_WORKBENCH_REPLAY?.trim().toLowerCase()
  return raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes'
}

function parseGatewayHostPort(url: string): { host: string; port: number } | null {
  try {
    const parsed = new URL(url)
    const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80
    if (!parsed.hostname || !Number.isFinite(port)) return null
    return { host: parsed.hostname, port }
  } catch {
    return null
  }
}

function probeTcp(host: string, port: number, timeoutMs = 2_000): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(ok)
    }
    const socket = net.connect({ host, port })
    const timer = setTimeout(() => finish(false), timeoutMs)
    socket.once('connect', () => {
      clearTimeout(timer)
      finish(true)
    })
    socket.once('error', () => {
      clearTimeout(timer)
      finish(false)
    })
  })
}

export interface WorkbenchRuntime {
  readonly store: TaskEventStore
  readonly info: TaskWorkbenchInfo
  readonly orchestrator: TaskWorkbenchOrchestrator | null
  /** Active ACP bridge when the real Hermes runtime is ready; null in replay/disabled modes. */
  readonly bridge: TaskAcpBridge | null
  ensureReady(): Promise<void>
  saveConfig(input: TaskWorkbenchConfigInput): Promise<TaskWorkbenchInfo>
  testConnection(input: TaskWorkbenchConnectionTestInput): Promise<TaskWorkbenchConnectionTestResult>
  recheckIsolation(): Promise<TaskWorkbenchInfo>
  shutdown(): Promise<void>
}

class DesktopTaskWorkbenchRuntime implements WorkbenchRuntime {
  readonly store: TaskEventStore
  readonly baseDir: string
  readonly stagingParent: string

  private readonly env: NodeJS.ProcessEnv
  private readonly featureFlagEnabled: boolean
  private readonly isReplay: boolean
  private readonly configStore: TaskWorkbenchConfigStore
  private currentInfo: TaskWorkbenchInfo
  private currentOrchestrator: TaskWorkbenchOrchestrator | null = null
  private currentBridge: TaskAcpBridge | null = null
  private readyPromise: Promise<void> | null = null
  private preparing: Promise<void> | null = null

  constructor() {
    this.env = process.env
    this.featureFlagEnabled = isTaskWorkbenchEnabled(this.env)
    this.baseDir = path.join(application.getPath('app.userdata'), 'TaskWorkbench')
    this.stagingParent = path.join(this.baseDir, 'staging')
    this.store = new TaskEventStore({ baseDir: path.join(this.baseDir, 'tasks') })
    this.configStore = new TaskWorkbenchConfigStore(this.baseDir)
    this.isReplay = this.featureFlagEnabled && replayRequested(this.env)

    if (!this.featureFlagEnabled) {
      this.currentInfo = {
        featureFlagEnabled: false,
        mode: 'disabled',
        reason: '任务工作台已通过 CS_TASK_WORKBENCH 关闭。'
      }
      return
    }

    if (this.isReplay) {
      const bridge = new TaskAcpBridge({
        transport: new ReplayTaskTransport(),
        probeGateway: { probe: async () => true }
      })
      fs.mkdirSync(this.stagingParent, { recursive: true })
      this.currentOrchestrator = new TaskWorkbenchOrchestrator({
        store: this.store,
        bridge,
        stagingParent: this.stagingParent,
        syntheticTransport: true,
        env: { ...this.env, CS_TASK_WORKBENCH: '1' },
        onTaskEvent: createTaskCoreEventObserver(),
        onTaskSucceeded: (task) =>
          getOpenAgentPluginRuntime().emitWorkflow('task.completed', {
            taskId: task.id,
            state: task.state,
            artifact: task.artifact ?? null
          })
      })
      this.currentBridge = bridge
      this.currentInfo = {
        featureFlagEnabled: true,
        mode: 'replay',
        reason: '合成回放模式：使用进程内确定性替身，不调用真实网关，仅用于界面与真实文件流程验证。'
      }
      return
    }

    this.currentInfo = {
      featureFlagEnabled: true,
      mode: 'disabled',
      reason: '正在检测本机 Hermes 与 WSL 隔离环境…',
      config: this.configStore.publicConfig()
    }
  }

  get info(): TaskWorkbenchInfo {
    return this.currentInfo
  }

  get orchestrator(): TaskWorkbenchOrchestrator | null {
    return this.currentOrchestrator
  }

  get bridge(): TaskAcpBridge | null {
    return this.currentBridge
  }

  ensureReady(): Promise<void> {
    if (this.preparing) return this.preparing
    if (!this.readyPromise) {
      this.readyPromise = this.prepare()
    }
    return this.readyPromise
  }

  private async prepare(): Promise<void> {
    if (!this.featureFlagEnabled) return
    if (this.isReplay) {
      if (this.currentOrchestrator) {
        try {
          await this.currentOrchestrator.reconcileAfterRestart()
        } catch (error) {
          logger.warn('reconcileAfterRestart failed', error as Error)
        }
      }
      return
    }
    await this.prepareReal()
  }

  private async detectWindowsHermes(): Promise<{ detected: boolean; path?: string; version?: string }> {
    try {
      const manager = application.get('BinaryManager') as
        | { getToolSnapshots?: (names: string[]) => Promise<Record<string, unknown>> }
        | undefined
      const snapshots = await manager?.getToolSnapshots?.(['hermes'])
      const snapshot = snapshots?.hermes as
        | {
            availability?: { source?: string; path?: string; version?: string }
            version?: string
          }
        | undefined
      const availability = snapshot?.availability
      if (availability && availability.source && availability.source !== 'none') {
        return {
          detected: true,
          ...(availability.path ? { path: availability.path } : {}),
          ...((availability.version ?? snapshot?.version)
            ? { version: (availability.version ?? snapshot?.version) as string }
            : {})
        }
      }
    } catch (error) {
      logger.debug('BinaryManager hermes detection unavailable', error as Error)
    }
    return { detected: false }
  }

  private async prepareReal(force = false): Promise<void> {
    if (this.preparing && !force) return this.preparing
    const work = (async () => {
      if (this.currentOrchestrator && !force) return
      const settings = this.configStore.resolve()
      const publicConfig = this.configStore.publicConfig()

      if (force) {
        try {
          await this.currentBridge?.reclaimAll()
        } catch {
          // ignore
        }
        this.currentBridge = null
        this.currentOrchestrator = null
      }

      const [windowsHermes, wsl] = await Promise.all([
        this.detectWindowsHermes(),
        detectWslHermes({ wslDistro: settings.wslDistro })
      ])
      const probe = await runIsolationProbe({
        wslDistro: settings.wslDistro,
        wslWorkspaceRoot: settings.wslWorkspaceRoot
      })
      const isolation: TaskWorkbenchIsolationStatus = {
        status: probe.ok ? 'passed' : 'failed',
        backend: 'wsl-bwrap',
        message: probe.message,
        checks: probe.checks
      }
      const hermes: TaskWorkbenchHermesStatus = {
        detected: windowsHermes.detected || wsl.ok,
        windowsDetected: windowsHermes.detected,
        ...(windowsHermes.path ? { windowsPath: windowsHermes.path } : {}),
        ...(windowsHermes.version ? { windowsVersion: windowsHermes.version } : {}),
        wslReady: wsl.ok,
        wslDetail: wsl.detail
      }

      if (!wsl.ok || !probe.ok) {
        const reasons: string[] = []
        if (!wsl.ok) reasons.push(`WSL 内 Hermes 尚未就绪：${wsl.detail}`)
        if (!probe.ok) reasons.push(`隔离验证未通过：${probe.message}`)
        this.currentInfo = {
          featureFlagEnabled: true,
          mode: 'disabled',
          reason: `${reasons.join('；')}。请完成配置或安装后重新检测；隔离通过前真实目录任务保持关闭。`,
          config: publicConfig,
          hermes,
          isolation
        }
        return
      }

      // A fresh runtime start is the recovery point for sandboxes left behind by a crash.
      try {
        await cleanupOrphanedSandboxes({
          wslDistro: settings.wslDistro,
          wslWorkspaceRoot: settings.wslWorkspaceRoot,
          profileDir: this.baseDir
        })
      } catch (error) {
        logger.warn('orphan sandbox cleanup failed', error as Error)
      }

      fs.mkdirSync(this.stagingParent, { recursive: true })
      const transport = new WslHermesTaskTransport({
        resolveSettings: () => this.configStore.resolve(),
        profileDir: this.baseDir,
        env: this.env
      })
      const gateway = parseGatewayHostPort(settings.gatewayUrl) ?? { host: '127.0.0.1', port: 8787 }
      const bridge = new TaskAcpBridge({
        transport,
        probeGateway: { probe: (host, port) => probeTcp(host, port) },
        gateway,
        cancelGraceMs: 3_000
      })
      const orchestrator = new TaskWorkbenchOrchestrator({
        store: this.store,
        bridge,
        stagingParent: this.stagingParent,
        syntheticTransport: false,
        prepareTemplate: (directory, prompt) => prepareReportTemplate(this.baseDir, directory, safeStorage, prompt),
        executorCapabilities: {
          confinesToDirectory: true,
          blocksLinks: true,
          blocksDirectWrites: true
        },
        env: { ...this.env, CS_TASK_WORKBENCH: '1' },
        onTaskEvent: createTaskCoreEventObserver(),
        onTaskSucceeded: (task) =>
          getOpenAgentPluginRuntime().emitWorkflow('task.completed', {
            taskId: task.id,
            state: task.state,
            artifact: task.artifact ?? null
          })
      })
      try {
        const reconciled = await orchestrator.reconcileAfterRestart()
        if (reconciled.length > 0) logger.info(`reconciled ${reconciled.length} task(s) after restart`)
      } catch (error) {
        logger.warn('reconcileAfterRestart failed', error as Error)
      }
      this.currentBridge = bridge
      this.currentOrchestrator = orchestrator
      this.currentInfo = {
        featureFlagEnabled: true,
        mode: 'hermes',
        reason: `真实 Hermes 模式：WSL（${settings.wslDistro}）+ bwrap 隔离已验证；任务经真实 Hermes 执行，写入前由你批准。`,
        config: publicConfig,
        hermes,
        isolation
      }
    })()
    const tracked: Promise<void> = work.finally(() => {
      if (this.preparing === tracked) this.preparing = null
    })
    this.preparing = tracked
    return tracked
  }

  private ensureNoActiveWork(): void {
    if (this.preparing) throw new Error('Hermes configuration check is already in progress')
    if (this.currentOrchestrator?.hasActiveWork() || (this.currentBridge?.activeLeaseKeys.length ?? 0) > 0) {
      throw new Error('当前有执行中或等待审批的任务，请先完成或拒绝后再修改配置或重新检测。')
    }
  }

  async saveConfig(input: TaskWorkbenchConfigInput): Promise<TaskWorkbenchInfo> {
    if (!this.featureFlagEnabled) throw new Error('任务工作台已关闭')
    if (this.isReplay) return this.currentInfo
    this.ensureNoActiveWork()
    this.configStore.save(input)
    this.currentInfo = {
      ...this.currentInfo,
      mode: 'disabled',
      reason: '正在应用新配置并重新检测 Hermes 与隔离环境…',
      config: this.configStore.publicConfig()
    }
    await this.prepareReal(true)
    return this.currentInfo
  }

  async recheckIsolation(): Promise<TaskWorkbenchInfo> {
    if (!this.featureFlagEnabled) return this.currentInfo
    if (this.isReplay) return this.currentInfo
    this.ensureNoActiveWork()
    this.currentInfo = {
      ...this.currentInfo,
      mode: 'disabled',
      reason: '正在重新检测 Hermes 与隔离环境…'
    }
    await this.prepareReal(true)
    return this.currentInfo
  }

  async testConnection(input: TaskWorkbenchConnectionTestInput): Promise<TaskWorkbenchConnectionTestResult> {
    const saved = this.configStore.resolve()
    let gatewayUrl = saved.gatewayUrl
    let wslDistro = saved.wslDistro
    let relayPythonPath = saved.relayPythonPath
    const suppliedKey = input.apiKey?.trim()
    let validationError: string | null = null
    try {
      if (input.gatewayUrl?.trim()) gatewayUrl = normalizeGatewayUrl(input.gatewayUrl)
      if (input.wslDistro?.trim()) wslDistro = normalizeWslDistro(input.wslDistro)
      if (input.wslWorkspaceRoot?.trim()) normalizeWslWorkspaceRoot(input.wslWorkspaceRoot)
      if (input.relayPythonPath != null) relayPythonPath = input.relayPythonPath.trim()
    } catch (error) {
      validationError = (error as Error).message
    }
    const baseResult = {
      relayPythonOk: false,
      relayPythonPath
    }
    if (validationError) {
      return {
        ...baseResult,
        ok: false,
        gatewayOk: false,
        gatewayMessage: validationError,
        sandboxOk: false,
        sandboxMessage: '配置无效，未执行 WSL 连通性测试'
      }
    }

    const apiKey = suppliedKey || (gatewayUrl === saved.gatewayUrl ? saved.apiKey : '')

    // 1. Direct Windows -> gateway check.
    let gatewayOk = false
    let gatewayStatus: number | undefined
    let gatewayMessage: string
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 6_000)
    try {
      const response = await fetch(`${gatewayUrl}/models`, {
        method: 'GET',
        redirect: 'error',
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
        signal: controller.signal
      })
      gatewayStatus = response.status
      if (response.status >= 200 && response.status < 300) {
        gatewayOk = true
        gatewayMessage = `网关可达（HTTP ${response.status}），/models 可访问`
      } else if (response.status === 401 || response.status === 403) {
        gatewayMessage = `网关可达但鉴权失败（HTTP ${response.status}），请检查 API Key`
      } else {
        gatewayMessage = `网关返回错误（HTTP ${response.status}）`
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      gatewayMessage = `无法连接网关：${message}`
    } finally {
      clearTimeout(timer)
    }

    // 2. Full sandbox chain: Windows Python relay -> WSL curl -> gateway.
    let relayPythonOk = false
    let sandboxOk = false
    let sandboxMessage: string
    const pythonPath = await findRelayPython({ explicit: relayPythonPath, env: this.env })
    if (!pythonPath) {
      sandboxMessage = '未找到本机 Python 3，无法启动 WSL 网关中继'
    } else {
      relayPythonOk = true
      let relay: Awaited<ReturnType<typeof startGatewayRelay>> | null = null
      try {
        const wslHost = await getWslHostIp(wslDistro)
        if (!wslHost) {
          sandboxMessage = `无法获取 WSL 发行版 ${wslDistro} 的默认网关地址`
        } else {
          relay = await startGatewayRelay({
            pythonPath,
            apiKey,
            listenHost: wslHost,
            targetUrl: gatewayUrl,
            env: this.env
          })
          const url = `${relay.baseUrl}/models`
          const probe = await probeUrlFromWsl({ wslDistro, url })
          if (probe.status != null && probe.status >= 200 && probe.status < 300) {
            sandboxOk = true
            sandboxMessage = `WSL 经 Windows 中继访问网关成功（HTTP ${probe.status}）`
          } else if (probe.status === 401 || probe.status === 403) {
            sandboxMessage = `WSL 经中继到达网关但鉴权失败（HTTP ${probe.status}）`
          } else {
            sandboxMessage = `WSL 经中继访问失败：${probe.detail}`
          }
        }
      } catch (error) {
        sandboxMessage = `WSL 中继测试失败：${(error as Error).message}`
      } finally {
        if (relay) {
          try {
            await relay.close()
          } catch {
            // ignore
          }
        }
      }
    }

    return {
      ok: gatewayOk && sandboxOk,
      gatewayOk,
      ...(gatewayStatus != null ? { gatewayStatus } : {}),
      gatewayMessage,
      sandboxOk,
      sandboxMessage,
      relayPythonOk,
      relayPythonPath: pythonPath ?? relayPythonPath
    }
  }

  async shutdown(): Promise<void> {
    try {
      await this.currentBridge?.reclaimAll()
    } catch {
      // ignore
    }
  }
}

let cached: WorkbenchRuntime | null = null

export function getTaskWorkbenchRuntime(): WorkbenchRuntime {
  if (!cached) cached = new DesktopTaskWorkbenchRuntime()
  return cached
}

/** Test-only hook to drop the cached singleton between isolated runs. */
export function resetTaskWorkbenchRuntimeForTest(): void {
  const previous = cached
  cached = null
  if (previous) void previous.shutdown().catch(() => {})
}

export type { TaskWorkbenchHermesConfig, ResolvedHermesSettings }
