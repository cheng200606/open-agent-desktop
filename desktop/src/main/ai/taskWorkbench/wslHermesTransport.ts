/**
 * Real Hermes ACP transport running inside WSL + bubblewrap.
 *
 * One transport session owns:
 *  - a Python HTTP relay on Windows (WSL cannot reach 127.0.0.1 and Node listeners are firewalled),
 *  - a fresh Linux work directory with copied read-only inputs and a per-session Hermes config,
 *  - a bwrap-confined `python3 -m acp_adapter.entry` ACP child process.
 *
 * The transport never approves writes inside the sandbox except the exact target output file.
 * Final approval and commit still happen in the main process against the original directory.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { runtimeId } from '@cherrystudio/agent-runtime'
import { connectAcpStdio, type AcpDesktopEvents } from '@cherrystudio/agent-runtime-acp/v1'
import { hermesAcpAdapter } from '@cherrystudio/agent-runtime-hermes-acp'
import { hermesCli } from '@cherrystudio/agent-runtime-hermes-acp/cli'
import { loggerService } from '@logger'

import { getOpenAgentPluginRuntime } from '../plugins/pluginRuntime'
import {
  RuntimeBridgeError,
  type StartSessionInput,
  type TaskAcpSession,
  type TaskAcpTransport,
  type RuntimeTurnEvent
} from '../runtime/acp/taskAcpBridge'
import { startTaskPluginBridge, type TaskPluginBridgeHandle, type TaskPluginRuntime } from './taskPluginBridge'
import type { ResolvedHermesSettings } from './taskWorkbenchConfig'
import { startGatewayRelay, type GatewayRelayHandle } from './wslGatewayRelay'
import {
  cleanupSandboxWorkDir,
  detectWslTaskPluginSupport,
  getWslHostIp,
  prepareSandboxWorkDir,
  readSandboxFile,
  WSL_BWRAP,
  sandboxArgs,
  WSL_PYTHON
} from './wslHermesSandbox'

const logger = loggerService.withContext('WslHermesTransport')

const DEFAULT_OUTPUT_NAME = 'report.md'
const SAFE_OUTPUT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.md$/i

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function withTimeout<T>(promise: Promise<T>, ms: number, message: string, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(ms)
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
  const result = Promise.withResolvers<T>()
  const abort = () => result.reject(signal?.aborted ? signal.reason : new Error(message))
  stop.addEventListener('abort', abort, { once: true })
  try {
    promise.then(result.resolve, result.reject)
    if (stop.aborted) abort()
    return await result.promise
  } finally {
    stop.removeEventListener('abort', abort)
  }
}

function waitForChildExit(child: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode != null || child.signalCode != null) {
      resolve()
      return
    }
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, timeoutMs)
    child.once('exit', finish)
  })
}

export interface WslHermesTransportOptions {
  /** Resolves current settings; called for each new session so edits apply without restart. */
  readonly resolveSettings: () => ResolvedHermesSettings | Promise<ResolvedHermesSettings>
  readonly profileDir: string
  readonly env?: NodeJS.ProcessEnv
  /** Test seam; production uses the existing developer-mode plugin singleton. */
  readonly pluginRuntime?: TaskPluginRuntime
}

export class WslHermesTaskTransport implements TaskAcpTransport {
  private readonly resolveSettings: WslHermesTransportOptions['resolveSettings']
  private readonly profileDir: string
  private readonly env: NodeJS.ProcessEnv
  private readonly pluginRuntime: TaskPluginRuntime

  constructor(options: WslHermesTransportOptions) {
    this.resolveSettings = options.resolveSettings
    this.profileDir = options.profileDir
    this.env = options.env ?? process.env
    this.pluginRuntime = options.pluginRuntime ?? getOpenAgentPluginRuntime()
  }

  async startSession(input: StartSessionInput): Promise<TaskAcpSession> {
    if (input.runtime !== 'hermes') {
      throw new RuntimeBridgeError('runtime_unavailable', 'v0.1 仅支持 Hermes 执行器')
    }
    const outputName = input.outputName ?? DEFAULT_OUTPUT_NAME
    if (!SAFE_OUTPUT_NAME.test(outputName) || path.posix.basename(outputName) !== outputName) {
      throw new RuntimeBridgeError('unsupported_format', `不支持的输出文件名：${outputName}`)
    }

    const { signal } = input
    signal?.throwIfAborted()
    const settings = await withTimeout(
      Promise.resolve(this.resolveSettings()),
      10_000,
      'Hermes configuration timed out',
      signal
    )
    const distro = settings.wslDistro
    const tag = `task-${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`
    const expectedOutputPath = `/work/${outputName}`

    let relay: GatewayRelayHandle | null = null
    let pluginBridge: TaskPluginBridgeHandle | null = null
    let workDir: string | null = null
    let child: ChildProcessWithoutNullStreams | null = null
    let client: ReturnType<typeof connectAcpStdio> | null = null
    let handle: Awaited<
      ReturnType<Awaited<ReturnType<ReturnType<typeof connectAcpStdio>['initialize']>>['create']>
    > | null = null
    let closed = false
    let exited = false
    let cleanupPromise: Promise<void> | null = null
    const sessionLifetime = new AbortController()
    let currentOnEvent: ((event: RuntimeTurnEvent) => void) | null = null
    let activeTurn = false

    const cleanup = (): Promise<void> => {
      if (!cleanupPromise) {
        cleanupPromise = (async () => {
          try {
            if (pluginBridge) await pluginBridge.close()
          } catch {
            // ignore
          }
          try {
            if (relay) await relay.close()
          } catch {
            // ignore
          }
          if (workDir) {
            try {
              await cleanupSandboxWorkDir(distro, workDir, tag, this.profileDir)
            } catch (error) {
              logger.warn('sandbox cleanup failed', error as Error)
            }
          }
        })()
      }
      return cleanupPromise
    }

    const terminate = async (reason: string): Promise<void> => {
      sessionLifetime.abort()
      if (exited && cleanupPromise) {
        await cleanup()
        return
      }
      try {
        client?.close(new Error(reason))
      } catch {
        // ignore
      }
      if (child && child.exitCode == null) {
        try {
          child.kill()
        } catch {
          // ignore
        }
        await waitForChildExit(child, 1_500)
      }
      exited = true
      await cleanup()
    }

    try {
      // 1. Relay on Windows forwarding to the configured OpenAI-compatible gateway.
      const pythonPath = await this.findPython(settings.relayPythonPath, signal)
      if (!pythonPath) {
        throw new RuntimeBridgeError(
          'runtime_unavailable',
          '未找到可用于 WSL 网关中继的本机 Python 3（可设置环境变量 CS_TASK_WORKBENCH_RELAY_PYTHON 或在配置中填写路径）'
        )
      }
      const wslHost = await getWslHostIp(distro, signal)
      if (!wslHost) {
        throw new RuntimeBridgeError('runtime_unavailable', `无法获取 WSL 发行版 ${distro} 的默认网关地址`)
      }
      relay = await startGatewayRelay({
        pythonPath,
        targetUrl: settings.gatewayUrl,
        apiKey: settings.apiKey,
        listenHost: wslHost,
        env: this.env,
        signal
      })
      pluginBridge = await startTaskPluginBridge({
        runtime: this.pluginRuntime,
        pythonPath,
        listenHost: wslHost,
        env: this.env,
        signal
      })
      if (pluginBridge) {
        const support = await detectWslTaskPluginSupport({ wslDistro: distro })
        if (!support.ok) throw new RuntimeBridgeError('runtime_unavailable', support.detail)
      }

      // 2. Per-session Hermes config + staged inputs inside WSL ext4.
      const hermesConfig = JSON.stringify({
        model: {
          provider: 'custom',
          default: input.model,
          base_url: relay.baseUrl,
          api_key: 'local',
          api_mode: 'chat_completions'
        },
        platform_toolsets: { acp: ['file', 'no_mcp'] },
        agent: { max_turns: 12 },
        memory: { memory_enabled: false, user_profile_enabled: false }
      })
      if (!fs.existsSync(path.join(input.cwd, 'inputs'))) {
        throw new RuntimeBridgeError('isolation_unverified', '暂存输入目录 inputs/ 不存在')
      }
      const prepared = await prepareSandboxWorkDir({
        wslDistro: distro,
        wslWorkspaceRoot: settings.wslWorkspaceRoot,
        tag,
        windowsInputsDir: path.join(input.cwd, 'inputs'),
        profileDir: this.profileDir,
        signal,
        hermesConfigJson: hermesConfig
      })
      workDir = prepared.workDir

      // 3. Launch bwrap-confined Hermes ACP child.
      signal?.throwIfAborted()
      const bwrapArgs = [...sandboxArgs(prepared.workDir, tag), WSL_PYTHON, '-m', 'acp_adapter.entry']
      const spawned: ChildProcessWithoutNullStreams = spawn(
        'wsl.exe',
        ['-d', distro, '-u', 'root', '--exec', WSL_BWRAP, ...bwrapArgs],
        {
          env: { ...this.env, WSL_UTF8: '1' },
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe']
        }
      )
      child = spawned
      // ACP diagnostics can contain gateway routes or raw model data.
      spawned.stderr.resume()
      spawned.once('error', (error) => {
        exited = true
        try {
          client?.close(new Error(`Hermes WSL process failed: ${error.message}`))
        } catch {
          // ignore
        }
      })
      spawned.once('exit', (code) => {
        exited = true
        if (!closed) {
          try {
            client?.close(new Error(`Hermes ACP process exited (code ${code ?? 'unknown'})`))
          } catch {
            // ignore
          }
          void cleanup()
        }
      })

      const permission = async (params: {
        toolCall?: { title?: string; rawInput?: unknown; raw_input?: unknown }
        options?: Array<{ kind?: string; optionId?: string }>
      }) => {
        const title = String(params.toolCall?.title ?? '')
        const raw = (params.toolCall?.rawInput ?? params.toolCall?.raw_input) as
          | { tool?: string; arguments?: { path?: string } }
          | undefined
        const rawPath = raw?.arguments?.path
        const rawPathOk = rawPath == null || rawPath === outputName || rawPath === expectedOutputPath
        const allowed = !closed && title === `Approve edit: ${expectedOutputPath}` && rawPathOk
        if (allowed) {
          const allow = params.options?.find((option) => option.kind === 'allow_once')
          if (allow?.optionId) {
            return { outcome: { outcome: 'selected' as const, optionId: allow.optionId } }
          }
        }
        try {
          currentOnEvent?.({
            kind: 'tool',
            summary: allowed
              ? `沙箱拒绝写入（缺少允许选项）：${title}`
              : `拒绝沙箱内非目标写入：${title || '未知请求'}`,
            tool: { name: 'write_file', status: 'denied' }
          })
        } catch {
          // ignore listener errors
        }
        const reject = params.options?.find((option) => option.kind === 'reject_once')
        if (reject?.optionId) {
          return { outcome: { outcome: 'selected' as const, optionId: reject.optionId } }
        }
        return { outcome: { outcome: 'cancelled' as const } }
      }

      const lastToolSignature = new Map<string, string>()
      const events = new Proxy(
        {
          opened: () => {},
          tool: (id: string, patch: Record<string, unknown>) => {
            const statusRaw = String(patch.status ?? '')
            const status: 'started' | 'completed' | 'denied' =
              statusRaw === 'completed'
                ? 'completed'
                : statusRaw === 'failed' || statusRaw === 'denied'
                  ? 'denied'
                  : 'started'
            const signature = `${status}:${String(patch.title ?? patch.name ?? '')}`
            if (lastToolSignature.get(id) === signature) return
            lastToolSignature.set(id, signature)
            const name = String(patch.kind ?? patch.name ?? 'tool')
            const label = String(patch.title ?? patch.name ?? name)
            try {
              currentOnEvent?.({
                kind: 'tool',
                summary: statusRaw ? `${label}（${statusRaw}）` : label,
                tool: { name, status }
              })
            } catch {
              // ignore
            }
          },
          content: () => {},
          notice: () => {}
        },
        { get: (target, key) => (key in target ? target[key as keyof typeof target] : () => {}) }
      ) as unknown as AcpDesktopEvents

      client = connectAcpStdio(spawned.stdin, spawned.stdout, {
        backendId: runtimeId<'backend'>(hermesCli.id),
        clientInfo: { name: 'open-agent-desktop', version: '0.1.0' },
        harness: hermesAcpAdapter,
        closeAndJoin: async () => {
          if (child && child.exitCode == null) {
            try {
              child.kill()
            } catch {
              // ignore
            }
            await waitForChildExit(child, 1_500)
          }
        },
        report: () => logger.warn('Hermes ACP protocol error'),
        callbacks: { permission: permission as never },
        events
      })

      const agent = await withTimeout(client.initialize(), 30_000, 'Hermes ACP initialize timed out', signal)
      const created = await withTimeout(
        agent.create(
          {
            cwd: '/work',
            mcpServers: pluginBridge
              ? [
                  {
                    ...pluginBridge.mcpServer,
                    args: [...pluginBridge.mcpServer.args],
                    env: pluginBridge.mcpServer.env.map((entry) => ({ ...entry }))
                  }
                ]
              : []
          },
          async () => {}
        ),
        30_000,
        'Hermes ACP session creation timed out',
        signal
      )
      signal?.throwIfAborted()
      handle = created
      const sessionId = String((created as { thread?: { id?: string } }).thread?.id ?? `hermes-${tag}`)
      logger.info(`Hermes sandbox session started: ${sessionId}`)

      const session: TaskAcpSession = {
        sessionId,
        async sendTurn(prompt, onEvent) {
          if (closed) throw new Error('Hermes session is closed')
          if (activeTurn) throw new Error('Hermes session already has an active turn')
          activeTurn = true
          currentOnEvent = onEvent
          try {
            await handle!.acp.runPrompt({
              inputId: runtimeId<'input'>(`turn-${Date.now().toString(36)}`),
              content: [{ type: 'text', text: prompt }]
            })
            const draft = workDir
              ? await readSandboxFile({
                  wslDistro: distro,
                  workDir,
                  fileName: outputName,
                  signal: sessionLifetime.signal
                })
              : null
            return draft != null ? { draft } : {}
          } finally {
            activeTurn = false
            currentOnEvent = null
          }
        },
        async cancel() {
          if (closed) return
          closed = true
          sessionLifetime.abort()
          const interrupt = (handle as { interrupt?: () => Promise<unknown> } | null)?.interrupt
          if (typeof interrupt === 'function') {
            try {
              await Promise.race([Promise.resolve(interrupt.call(handle)), delay(700)])
            } catch {
              // ignore; forced cleanup below
            }
          }
          await terminate('Hermes session cancelled')
        },
        async close() {
          if (closed) return
          closed = true
          try {
            if (client) await Promise.race([client.shutdown(), delay(1_200)])
          } catch {
            // shutdown is best effort
          }
          await terminate('Hermes session closed')
        }
      }
      return session
    } catch (error) {
      closed = true
      await terminate('Hermes session startup failed')
      signal?.throwIfAborted()
      if (error instanceof RuntimeBridgeError) throw error
      if (error instanceof Error && error.message.includes('timed out')) {
        throw new RuntimeBridgeError('start_timeout', 'Hermes startup timed out', true)
      }
      throw new RuntimeBridgeError('runtime_unavailable', 'Hermes sandbox session could not be started')
    }
  }

  private async findPython(explicit: string, signal?: AbortSignal): Promise<string | null> {
    const { findRelayPython } = await import('./wslGatewayRelay')
    return findRelayPython({ explicit, env: this.env, signal })
  }
}
