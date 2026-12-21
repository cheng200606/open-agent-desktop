import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { TaskAcpBridge } from '../../runtime/acp/taskAcpBridge'
import { TaskEventStore } from '../taskEventStore'
import { TaskWorkbenchOrchestrator, type StartTaskInput } from '../taskWorkbenchService'
import { cleanupOrphanedSandboxes, WSL_PYTHON, wslExec } from '../wslHermesSandbox'
import { WslHermesTaskTransport } from '../wslHermesTransport'

const enabled = process.env.RUN_WSL_HERMES_PROCESS_E2E === '1'
const GATEWAY = process.env.WSL_E2E_GATEWAY ?? 'http://127.0.0.1:8787/v1'
const MODEL = process.env.WSL_E2E_MODEL ?? 'deepseek-v4.1-flash'
const RELAY_PYTHON = path.resolve(process.cwd(), '..', '.m1', 'h314', 'Scripts', 'python.exe')
const EVIDENCE = path.resolve(process.cwd(), '..', 'handoff', 'evidence', 'T15-A06-process.json')

const config = {
  gatewayUrl: GATEWAY,
  model: MODEL,
  wslDistro: 'Ubuntu',
  wslWorkspaceRoot: '/opt/openagent/work',
  relayPythonPath: RELAY_PYTHON,
  apiKey: '',
  apiKeySource: 'none' as const
}

async function waitFor(read: () => boolean, message: string, timeout = 150_000): Promise<void> {
  let readError: unknown
  // expect.poll retries predicate exceptions; capture terminal task failures so they fail immediately.
  await expect
    .poll(
      () => {
        try {
          return read()
        } catch (error) {
          readError = error
          return true
        }
      },
      { interval: 75, timeout, message }
    )
    .toBe(true)
  if (readError) throw readError
}

/** Finds and optionally kills only processes whose environment carries this profile's owned task tag. */
async function ownedSandboxProcesses(
  profileDir: string,
  action: 'list' | 'kill',
  extraTags: readonly string[] = []
): Promise<{ tags: string[]; pids: number[] }> {
  const profile = createHash('sha256').update(path.resolve(profileDir).toLowerCase()).digest('hex')
  const script = String.raw`
import json, os, re, signal, sys
profile, action, extra_json = sys.argv[1:4]
root = '/opt/openagent/work'
owned = set()
if os.path.isdir(root):
    for name in os.listdir(root):
        if not re.fullmatch(r'task-[a-f0-9]{16}', name):
            continue
        try:
            with open(os.path.join(root, name, '.owner'), 'rb') as marker:
                if marker.read(256) == f'openagent-sandbox-v1 {profile} {name}\n'.encode('ascii'):
                    owned.add(name)
        except OSError:
            pass
owned.update(json.loads(extra_json))
labels = {f'OPENAGENT_TASK_TAG={name}'.encode('ascii') for name in owned}
pids = set()
for entry in os.listdir('/proc'):
    if not entry.isdigit():
        continue
    try:
        with open(f'/proc/{entry}/environ', 'rb') as stream:
            if labels.isdisjoint(stream.read().split(b'\0')):
                continue
        if action == 'kill':
            os.kill(int(entry), signal.SIGKILL)
        pids.add(int(entry))
    except (OSError, ProcessLookupError, PermissionError):
        pass
print(json.dumps({'tags': sorted(owned), 'pids': sorted(pids)}))
`
  const result = await wslExec({
    distro: config.wslDistro,
    args: [WSL_PYTHON, '-I', '-S', '-c', script, profile, action, JSON.stringify(extraTags)],
    timeoutMs: 15_000
  })
  expect(result.code, result.stderr).toBe(0)
  return JSON.parse(result.stdout.trim()) as { tags: string[]; pids: number[] }
}

describe.skipIf(!enabled)('A06 real WSL Hermes process stop/crash matrix', () => {
  let root = ''
  let store: TaskEventStore
  let bridge: TaskAcpBridge
  let orchestrator: TaskWorkbenchOrchestrator
  let workspace = ''
  let profileDir = ''
  const evidence: Record<string, unknown>[] = []

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'oad-a06-process-'))
    workspace = path.join(root, 'workspace')
    profileDir = path.join(root, 'profile')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(profileDir, { recursive: true })
    mkdirSync(path.join(root, 'staging'), { recursive: true })
    writeFileSync(path.join(workspace, 'a.md'), '- [ ] Check invoice 842\n- [x] Archive 011\n- [ ] Review quote 317\n')
    writeFileSync(path.join(workspace, 'b.md'), '- [ ] Schedule demo 625\n')
    const transport = new WslHermesTaskTransport({
      resolveSettings: () => ({ ...config }),
      profileDir,
      env: process.env
    })
    bridge = new TaskAcpBridge({ transport, cancelGraceMs: 3_000, turnTimeoutMs: 150_000 })
    store = new TaskEventStore({ baseDir: path.join(root, 'tasks') })
    orchestrator = new TaskWorkbenchOrchestrator({
      store,
      bridge,
      stagingParent: path.join(root, 'staging'),
      executorCapabilities: { confinesToDirectory: true, blocksLinks: true, blocksDirectWrites: true },
      env: { CS_TASK_WORKBENCH: '1' }
    })
    await cleanupOrphanedSandboxes({
      wslDistro: config.wslDistro,
      wslWorkspaceRoot: config.wslWorkspaceRoot,
      profileDir
    })
  }, 60_000)

  afterAll(async () => {
    if (orchestrator) {
      for (const task of store.listTasks()) {
        const current = store.getTask(task.id)
        if (current && !['succeeded', 'failed', 'rejected', 'cancelled', 'interrupted'].includes(current.state)) {
          await orchestrator
            .stop(task.id, { taskId: task.id, expectedRevision: current.revision })
            .catch(() => undefined)
        }
      }
      await bridge.reclaimAll()
    }
    if (profileDir) {
      await cleanupOrphanedSandboxes({
        wslDistro: config.wslDistro,
        wslWorkspaceRoot: config.wslWorkspaceRoot,
        profileDir
      }).catch(() => undefined)
    }
    if (evidence.length) {
      mkdirSync(path.dirname(EVIDENCE), { recursive: true })
      writeFileSync(EVIDENCE, JSON.stringify({ gateway: GATEWAY, model: MODEL, cases: evidence }, null, 2))
    }
    if (root) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }, 60_000)

  async function begin(label: string): Promise<string> {
    const input: StartTaskInput = {
      requestId: `a06-${label}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      sessionId: `a06-${label}`,
      workspaceId: `a06-${label}`,
      runtime: 'hermes',
      model: MODEL,
      prompt: '列出所有未完成事项。',
      sourceDir: workspace,
      inputNames: ['a.md', 'b.md']
    }
    const task = await orchestrator.startTask(input, true)
    return task.id
  }

  function failFast(taskId: string): void {
    const task = store.getTask(taskId)
    if (task && ['failed', 'rejected', 'cancelled', 'interrupted'].includes(task.state)) {
      throw new Error(
        `Task reached ${task.state} before the expected observation: ${JSON.stringify({
          error: task.error,
          lastSeq: task.lastSeq,
          lastEvents: store
            .readEvents(taskId)
            .slice(-4)
            .map((event) => ({ type: event.type, payload: event.payload }))
        })}`
      )
    }
  }

  async function stopAndAssert(taskId: string, label: string): Promise<void> {
    const before = store.getTask(taskId)!
    const ownedBefore = await ownedSandboxProcesses(profileDir, 'list')
    const startedAt = Date.now()
    const stopped = await orchestrator.stop(taskId, { taskId, expectedRevision: before.revision })
    const elapsedMs = Date.now() - startedAt
    expect(stopped.state).toBe('cancelled')
    expect(elapsedMs, 'cooperative stop + forced child reclaim must stay bounded').toBeLessThan(12_000)
    const finalSeq = stopped.lastSeq
    const finalState = stopped.state
    const approvalCount = store.readEvents(taskId).filter((event) => event.type === 'approval.requested').length
    await new Promise((resolve) => setTimeout(resolve, 750))
    expect(store.getTask(taskId)?.state).toBe(finalState)
    expect(store.getTask(taskId)?.lastSeq).toBe(finalSeq)
    expect(store.readEvents(taskId).filter((event) => event.type === 'approval.requested')).toHaveLength(approvalCount)
    expect(store.readEvents(taskId).some((event) => event.type === 'commit.result')).toBe(false)
    expect(existsSync(path.join(workspace, 'report.md'))).toBe(false)
    expect((await ownedSandboxProcesses(profileDir, 'list', ownedBefore.tags)).pids).toEqual([])
    expect(orchestrator.hasActiveWork()).toBe(false)
    evidence.push({
      case: label,
      outcome: 'cancelled',
      elapsedMs,
      finalSeq,
      reportWritten: false,
      remainingProcesses: 0
    })
  }

  it('stops during session creation, tool execution and while awaiting approval without late side effects', async () => {
    const creating = await begin('creating')
    await waitFor(() => {
      failFast(creating)
      return ['preparing', 'running'].includes(store.getTask(creating)?.state ?? '')
    }, 'task entered creation')
    await stopAndAssert(creating, 'stop_during_session_creation')

    const executing = await begin('executing')
    await waitFor(() => {
      failFast(executing)
      return store
        .readEvents(executing)
        .some((event) => event.type === 'tool.event' && event.payload.status === 'started')
    }, 'a real Hermes tool call started')
    await stopAndAssert(executing, 'stop_during_tool_execution')

    const awaiting = await begin('awaiting')
    await waitFor(() => {
      failFast(awaiting)
      return store.getTask(awaiting)?.state === 'awaitingApproval'
    }, 'a real approval was requested')
    await stopAndAssert(awaiting, 'stop_while_awaiting_approval')
  }, 420_000)

  it('classifies a real killed executor as process_exited and reclaims its tagged process tree', async () => {
    const taskId = await begin('crash')
    await waitFor(() => {
      failFast(taskId)
      return store.readEvents(taskId).some((event) => event.type === 'tool.event' && event.payload.status === 'started')
    }, 'a real Hermes tool call started before the crash')
    const killed = await ownedSandboxProcesses(profileDir, 'kill')
    expect(killed.tags.length).toBeGreaterThan(0)
    expect(killed.pids.length).toBeGreaterThan(0)
    await waitFor(() => store.getTask(taskId)?.state === 'failed', 'executor crash reached failed state', 30_000)
    const failed = store.getTask(taskId)!
    expect(failed.error?.code).toBe('process_exited')
    expect(existsSync(path.join(workspace, 'report.md'))).toBe(false)
    const seq = failed.lastSeq
    await new Promise((resolve) => setTimeout(resolve, 750))
    expect(store.getTask(taskId)?.lastSeq).toBe(seq)
    expect((await ownedSandboxProcesses(profileDir, 'list', killed.tags)).pids).toEqual([])
    expect(orchestrator.hasActiveWork()).toBe(false)
    evidence.push({
      case: 'real_process_kill',
      outcome: failed.state,
      errorCode: failed.error?.code,
      killedTags: killed.tags.length,
      killedProcesses: killed.pids.length,
      reportWritten: false,
      remainingProcesses: 0
    })

    // Inputs remain pristine after every stop/crash scenario.
    expect(readFileSync(path.join(workspace, 'a.md'), 'utf8')).toBe(
      '- [ ] Check invoice 842\n- [x] Archive 011\n- [ ] Review quote 317\n'
    )
    expect(readFileSync(path.join(workspace, 'b.md'), 'utf8')).toBe('- [ ] Schedule demo 625\n')
  }, 240_000)
})
