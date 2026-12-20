import fs from 'node:fs'
import path from 'node:path'

import { application } from '@application'
import { loggerService } from '@logger'
import { isTaskWorkbenchEnabled } from '@shared/ai/taskWorkbench'
import type { TaskWorkbenchInfo } from '@shared/ipc/schemas/taskWorkbench'

import {
  TaskAcpBridge,
  type RuntimeTurnEvent,
  type StartSessionInput,
  type TaskAcpSession,
  type TaskAcpTransport
} from '../runtime/acp/taskAcpBridge'
import { expectedReportLines } from './reportValidator'
import { TaskEventStore } from './taskEventStore'
import { TaskWorkbenchOrchestrator } from './taskWorkbenchService'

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

interface WorkbenchRuntime {
  readonly info: TaskWorkbenchInfo
  readonly store: TaskEventStore
  readonly orchestrator: TaskWorkbenchOrchestrator | null
}

let cached: WorkbenchRuntime | null = null

function createRuntime(): WorkbenchRuntime {
  const env = process.env
  const featureFlagEnabled = isTaskWorkbenchEnabled(env)
  const baseDir = path.join(application.getPath('app.userdata'), 'TaskWorkbench')
  const store = new TaskEventStore({ baseDir: path.join(baseDir, 'tasks') })

  if (!featureFlagEnabled) {
    return {
      info: {
        featureFlagEnabled,
        mode: 'disabled',
        reason: '任务工作台已通过 CS_TASK_WORKBENCH 关闭。'
      },
      store,
      orchestrator: null
    }
  }

  if (!replayRequested(env)) {
    return {
      info: {
        featureFlagEnabled,
        mode: 'disabled',
        reason:
          '真实执行器的目录隔离尚未验证，真实目录任务保持关闭。可设置 CS_TASK_WORKBENCH_REPLAY=1 启动离线回放界面（不调用真实网关）。'
      },
      store,
      orchestrator: null
    }
  }

  const bridge = new TaskAcpBridge({
    transport: new ReplayTaskTransport(),
    // The replay transport never reaches the network, so the gateway probe is a local stub.
    probeGateway: { probe: async () => true }
  })
  const stagingParent = path.join(baseDir, 'staging')
  fs.mkdirSync(stagingParent, { recursive: true })
  const orchestrator = new TaskWorkbenchOrchestrator({
    store,
    bridge,
    stagingParent,
    syntheticTransport: true,
    env: { ...env, CS_TASK_WORKBENCH: '1' }
  })

  // Reconcile prior unfinished tasks once per app start; never blocks UI requests.
  void orchestrator
    .reconcileAfterRestart({ targetRoot: baseDir })
    .then((tasks) => {
      if (tasks.length > 0) logger.info(`reconciled ${tasks.length} unfinished task(s) after restart`)
    })
    .catch((error) => {
      logger.warn('reconcileAfterRestart failed', error as Error)
    })

  return {
    info: {
      featureFlagEnabled,
      mode: 'replay',
      reason: '合成回放模式：使用进程内确定性替身，不调用真实网关，仅用于界面与真实文件流程验证。'
    },
    store,
    orchestrator
  }
}

export function getTaskWorkbenchRuntime(): WorkbenchRuntime {
  if (!cached) cached = createRuntime()
  return cached
}

/** Test-only hook to drop the cached singleton between isolated runs. */
export function resetTaskWorkbenchRuntimeForTest(): void {
  cached = null
}
