import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { makeTaskEvent, type TaskEvent, type TaskRecord } from '@shared/ai/taskWorkbench'

import {
  TaskAcpBridge,
  type RuntimeTurnEvent,
  type StartSessionInput,
  type TaskAcpSession,
  type TaskAcpTransport
} from '../../runtime/acp/taskAcpBridge'
import { hashContent } from '../commitGate'
import { TaskEventStore } from '../taskEventStore'
import {
  inspectInterruptedTask,
  verifiedArtifactPath,
  TaskWorkbenchError,
  TaskWorkbenchOrchestrator,
  type StartTaskInput,
  type TaskWorkbenchOptions
} from '../taskWorkbenchService'

const GOLDEN = 'a.md: Check invoice 842\na.md: Review quote 317\nb.md: Schedule demo 625'
const SOURCE_A = '# A\n- [ ] Check invoice 842\n- [x] Archive 011\n- [ ] Review quote 317\n'
const SOURCE_B = '- [ ] Schedule demo 625\n'
const WRONG_DRAFT = 'a.md: Check invoice 842\nb.md: Schedule demo 625'

type TurnStep = (
  prompt: string,
  onEvent: (event: RuntimeTurnEvent) => void
) => Promise<{ draft?: string }> | { draft?: string }

interface FakeSession extends TaskAcpSession {
  cancelled: number
  closed: number
  turns: string[]
}

function createFake(steps: TurnStep[] = []) {
  const started: StartSessionInput[] = []
  const sessions: FakeSession[] = []
  let turn = 0
  const transport: TaskAcpTransport = {
    async startSession(input) {
      started.push(input)
      const session: FakeSession = {
        sessionId: `session-${started.length}`,
        cancelled: 0,
        closed: 0,
        turns: [],
        async sendTurn(prompt, onEvent) {
          session.turns.push(prompt)
          onEvent({ kind: 'session', summary: 'Session ready' })
          onEvent({ kind: 'tool', summary: 'Read inputs/a.md', tool: { name: 'read_file', status: 'completed' } })
          const step = steps[turn++] ?? (() => ({ draft: GOLDEN }))
          return await step(prompt, onEvent)
        },
        async cancel() {
          session.cancelled += 1
        },
        async close() {
          session.closed += 1
        }
      }
      sessions.push(session)
      return session
    }
  }
  return { transport, started, sessions }
}

interface SetupOptions {
  prepareTemplate?: TaskWorkbenchOptions['prepareTemplate']
  probe?: boolean
  synthetic?: boolean
  capabilities?: TaskWorkbenchOptions['executorCapabilities']
  cleanupWorkspace?: TaskWorkbenchOptions['cleanupWorkspace']
  env?: Record<string, string | undefined>
}

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function setup(steps: TurnStep[] = [], options: SetupOptions = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oad-t07-'))
  tempDirs.push(root)
  const sourceDir = path.join(root, 'source')
  const targetRoot = path.join(root, 'target')
  const stagingParent = path.join(root, 'staging')
  const storeDir = path.join(root, 'store')
  fs.mkdirSync(sourceDir, { recursive: true })
  fs.mkdirSync(targetRoot, { recursive: true })
  fs.mkdirSync(stagingParent, { recursive: true })
  fs.writeFileSync(path.join(sourceDir, 'a.md'), SOURCE_A, 'utf8')
  fs.writeFileSync(path.join(sourceDir, 'b.md'), SOURCE_B, 'utf8')

  const fake = createFake(steps)
  const bridge = new TaskAcpBridge({
    transport: fake.transport,
    probeGateway: { probe: async () => options.probe ?? true }
  })
  const store = new TaskEventStore({ baseDir: storeDir })
  const orchestrator = new TaskWorkbenchOrchestrator({
    store,
    bridge,
    stagingParent,
    syntheticTransport: options.synthetic ?? true,
    prepareTemplate: options.prepareTemplate,
    ...(options.capabilities ? { executorCapabilities: options.capabilities } : {}),
    ...(options.cleanupWorkspace ? { cleanupWorkspace: options.cleanupWorkspace } : {}),
    env: options.env ?? {}
  })
  const input = (overrides: Partial<StartTaskInput> = {}): StartTaskInput => ({
    requestId: 'req-1',
    sessionId: 'session-record-1',
    workspaceId: 'workspace-1',
    runtime: 'hermes',
    model: 'deepseek-v4.1-flash',
    prompt: 'List every unfinished item from the provided files.',
    sourceDir,
    targetRoot,
    inputNames: ['a.md', 'b.md'],
    ...overrides
  })
  return { root, sourceDir, targetRoot, stagingParent, storeDir, store, bridge, fake, orchestrator, input }
}

async function waitFor<T>(probe: () => T | undefined, timeoutMs = 2000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = probe()
    if (value) return value
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function decisionFor(task: TaskRecord) {
  return {
    taskId: task.id,
    expectedRevision: task.revision,
    approvalId: task.pendingApproval!.approvalId
  }
}

function appendRaw(
  store: TaskEventStore,
  taskId: string,
  events: Array<Omit<TaskEvent, 'taskId' | 'eventId' | 'timestamp'>>
): TaskRecord {
  let current = store.getTask(taskId)!
  for (const event of events) {
    const full = {
      ...event,
      taskId,
      eventId: `${taskId}:${event.seq}`,
      timestamp: new Date().toISOString()
    } as TaskEvent
    const result = store.appendEvent(full)
    if (result.status !== 'applied') throw new Error(`append failed: ${result.status}`)
    current = result.task
  }
  return current
}

describe('TaskWorkbenchOrchestrator lifecycle', () => {
  it('runs the happy path: isolated staging -> validation -> approval -> single commit', async () => {
    const ctx = setup()
    const task = await ctx.orchestrator.startTask(ctx.input())

    expect(task.state).toBe('awaitingApproval')
    expect(ctx.fake.started).toHaveLength(1)
    const cwd = ctx.fake.started[0].cwd
    expect(cwd.startsWith(ctx.stagingParent)).toBe(true)
    expect(cwd).not.toBe(ctx.sourceDir)
    expect(ctx.fake.sessions[0].turns[0]).toContain('inputs/a.md, inputs/b.md')
    expect(ctx.fake.sessions[0].turns[0]).toContain('report.md')
    // Nothing is written to the target before approval.
    expect(fs.existsSync(path.join(ctx.targetRoot, 'report.md'))).toBe(false)
    expect(task.artifact?.sha256).toBe(hashContent(GOLDEN))
    expect(task.pendingApproval?.candidateContent).toBe(GOLDEN)
    expect(task.pendingApproval?.sources.map((item) => item.name)).toEqual(['a.md', 'b.md'])
    expect(task.pendingApproval?.diff).toContain('+a.md: Check invoice 842')
    expect(task.pendingApproval?.diff).toContain('+b.md: Schedule demo 625')
    expect(task.pendingApproval?.revision).toBe(task.revision)
    expect(task.pendingApproval?.targetPath).toBe('report.md')

    // Double send with the same requestId returns the original task and starts nothing new.
    const repeated = await ctx.orchestrator.startTask(ctx.input())
    expect(repeated.id).toBe(task.id)
    expect(repeated.lastSeq).toBe(task.lastSeq)
    expect(repeated.revision).toBe(task.revision)
    expect(ctx.fake.started).toHaveLength(1)

    const done = await ctx.orchestrator.approve(task.id, decisionFor(task))
    expect(done.state).toBe('succeeded')
    expect(done.pendingApproval).toBeUndefined()
    expect(done.error).toBeUndefined()
    expect(fs.readFileSync(path.join(ctx.targetRoot, 'report.md'), 'utf8')).toBe(GOLDEN)
    expect(done.artifact?.sha256).toBe(hashContent(GOLDEN))
    // Staging is cleaned once the task reaches a terminal state.
    expect(fs.readdirSync(ctx.stagingParent)).toEqual([])
    // Replaying the same approval never writes again.
    await expect(ctx.orchestrator.approve(task.id, decisionFor(task))).rejects.toMatchObject({
      code: 'approval_replayed'
    })
    expect(ctx.fake.started).toHaveLength(1)
  })

  it('does not turn a committed result into an IPC error when staging cleanup is blocked', async () => {
    let cleanupRoot: string | undefined
    const ctx = setup([], {
      cleanupWorkspace: (staging) => {
        cleanupRoot = staging.root
        throw Object.assign(new Error('simulated persistent directory lock'), { code: 'EPERM' })
      }
    })
    const task = await ctx.orchestrator.startTask(ctx.input())

    const done = await ctx.orchestrator.approve(task.id, decisionFor(task))
    expect(done.state).toBe('succeeded')
    expect(fs.readFileSync(path.join(ctx.targetRoot, 'report.md'), 'utf8')).toBe(GOLDEN)
    expect(cleanupRoot).toBe(path.join(ctx.stagingParent, `staging-${task.id}`))
    // The blocked directory remains isolated under staging; the committed artifact is unaffected.
    expect(fs.existsSync(path.join(ctx.stagingParent, `staging-${task.id}`))).toBe(true)
    const pending = await ctx.orchestrator.startTask(ctx.input({ requestId: 'pending' }))
    const unrelated = path.join(ctx.stagingParent, 'staging-unrelated')
    fs.mkdirSync(unrelated)
    const fresh = new TaskWorkbenchOrchestrator({
      store: ctx.store,
      bridge: ctx.bridge,
      stagingParent: ctx.stagingParent
    })
    await fresh.reconcileAfterRestart()
    expect(fs.existsSync(cleanupRoot!)).toBe(false)
    expect(fs.existsSync(unrelated)).toBe(true)
    expect(fs.existsSync(path.join(ctx.stagingParent, `staging-${pending.id}`))).toBe(true)
  })

  it('opens only committed, unchanged artifacts under the original destination after restart', async () => {
    const ctx = setup()
    const awaiting = await ctx.orchestrator.startTask(ctx.input())
    expect(() => verifiedArtifactPath(ctx.store, awaiting.id)).toThrow()
    await ctx.orchestrator.approve(awaiting.id, decisionFor(awaiting))
    const fresh = new TaskEventStore({ baseDir: ctx.storeDir })
    const file = path.join(ctx.targetRoot, 'report.md')
    expect(verifiedArtifactPath(fresh, awaiting.id)).toBe(file)
    fs.writeFileSync(file, GOLDEN.replace('842', '999'))
    expect(() => verifiedArtifactPath(fresh, awaiting.id)).toThrow()
    fs.unlinkSync(file)
    expect(() => verifiedArtifactPath(fresh, awaiting.id)).toThrow()
  })

  it('returns early for background starts, blocks a second execution and permits stopping', async () => {
    const ctx = setup()
    const task = await ctx.orchestrator.startTask(ctx.input(), true)
    expect(task.state).toBe('preparing')
    await expect(ctx.orchestrator.startTask(ctx.input({ requestId: 'other' }), true)).rejects.toMatchObject({
      code: 'invalid_request'
    })
    const active = ctx.store.getTask(task.id)!
    const stopped = await ctx.orchestrator.stop(task.id, { taskId: task.id, expectedRevision: active.revision })
    expect(stopped.state).toBe('cancelled')
    await waitFor(() => !ctx.orchestrator.hasActiveWork() || undefined)
    expect(ctx.store.listTasks()).toHaveLength(1)
  })

  it('refuses to treat the previous report as an input before sending data', async () => {
    const ctx = setup()
    const task = await ctx.orchestrator.startTask(ctx.input({ targetRoot: ctx.sourceDir, outputName: 'A.md' }))
    expect(task.state).toBe('failed')
    expect(ctx.fake.started).toHaveLength(0)
    expect(fs.readFileSync(path.join(ctx.sourceDir, 'a.md'), 'utf8')).toBe(SOURCE_A)
  })

  it('returns the existing task when the feature flag is off only for new tasks (flag blocks creation)', async () => {
    const ctx = setup([], { env: { CS_TASK_WORKBENCH: 'off' } })
    await expect(ctx.orchestrator.startTask(ctx.input())).rejects.toBeInstanceOf(TaskWorkbenchError)
    await expect(ctx.orchestrator.startTask(ctx.input())).rejects.toMatchObject({ code: 'task_workbench_disabled' })
    expect(ctx.store.listTasks()).toHaveLength(0)
    expect(ctx.fake.started).toHaveLength(0)
  })
})

describe('TaskWorkbenchOrchestrator validation', () => {
  it('retries once with a correction prompt containing the validation issues, then commits', async () => {
    const ctx = setup([() => ({ draft: WRONG_DRAFT })])
    const task = await ctx.orchestrator.startTask(ctx.input())

    expect(task.state).toBe('awaitingApproval')
    expect(task.attempt).toBe(1)
    expect(ctx.fake.started).toHaveLength(1)
    expect(ctx.fake.sessions[0].turns).toHaveLength(2)
    expect(ctx.fake.sessions[0].turns[1]).toContain('missing_line')
    expect(ctx.fake.sessions[0].turns[1]).toContain('First call read_file')
    expect(ctx.fake.sessions[0].turns[1]).toContain('Then call write_file')
    expect(ctx.fake.sessions[0].turns[1]).toContain('Do not use a partial edit')
    expect(ctx.fake.sessions[0].turns[1]).toContain(GOLDEN.trimEnd())
    const validations = ctx.store
      .readEvents(task.id)
      .filter((event): event is Extract<TaskEvent, { type: 'validation.result' }> => event.type === 'validation.result')
    expect(validations.map((event) => event.payload.ok)).toEqual([false, true])
    expect(validations.map((event) => event.payload.attempt)).toEqual([1, 2])
    expect(task.pendingApproval?.candidateContent).toBe(GOLDEN)
  })

  it('fails the task when the corrected report is still invalid and never commits', async () => {
    const ctx = setup([() => ({ draft: WRONG_DRAFT }), () => ({ draft: WRONG_DRAFT })])
    const task = await ctx.orchestrator.startTask(ctx.input())

    expect(task.state).toBe('failed')
    expect(task.error?.code).toBe('validation_failed')
    expect(task.attempt).toBe(1)
    expect(ctx.fake.sessions[0].turns).toHaveLength(2)
    expect(task.artifact).toBeUndefined()
    expect(task.pendingApproval).toBeUndefined()
    const events = ctx.store.readEvents(task.id)
    expect(events.some((event) => event.type === 'approval.requested')).toBe(false)
    expect(events.some((event) => event.type === 'commit.intent')).toBe(false)
    expect(fs.existsSync(path.join(ctx.targetRoot, 'report.md'))).toBe(false)
    expect(fs.readdirSync(ctx.stagingParent)).toEqual([])
  })

  it('succeeds without writing a file when there are no pending items', async () => {
    const ctx = setup([() => ({ draft: '' })])
    fs.writeFileSync(path.join(ctx.sourceDir, 'a.md'), '# A\n- [x] Archive 011\n', 'utf8')
    const task = await ctx.orchestrator.startTask(ctx.input({ inputNames: ['a.md'], requestId: 'req-empty' }))

    expect(task.state).toBe('succeeded')
    expect(task.artifact).toBeUndefined()
    const events = ctx.store.readEvents(task.id)
    expect(events.some((event) => event.type === 'approval.requested')).toBe(false)
    const lastChange = [...events].reverse().find((event) => event.type === 'state.changed')
    expect(lastChange && lastChange.type === 'state.changed' && lastChange.payload.reason).toBe('no_pending_items')
    expect(fs.readdirSync(ctx.targetRoot)).toEqual([])
  })

  it('rejects a model that merely claims the output is done when the report is invalid', async () => {
    const ctx = setup([() => ({ draft: 'DONE' }), () => ({ draft: 'DONE' })])
    const task = await ctx.orchestrator.startTask(ctx.input())
    expect(task.state).toBe('failed')
    expect(task.error?.code).toBe('validation_failed')
    expect(fs.existsSync(path.join(ctx.targetRoot, 'report.md'))).toBe(false)
  })
})

describe('TaskWorkbenchOrchestrator approval and commit gate', () => {
  it.each(['approve', 'reject', 'conflict', 'cancel'])(
    'captures a template only after verified success (%s)',
    async (action) => {
      let saved = 0
      const ctx = setup([], {
        prepareTemplate: () => () => {
          saved++
        }
      })
      const task = await ctx.orchestrator.startTask(ctx.input())
      expect(saved).toBe(0)
      if (action === 'conflict') fs.writeFileSync(path.join(ctx.targetRoot, 'report.md'), 'external edit')
      if (action === 'reject') await ctx.orchestrator.reject(task.id, decisionFor(task))
      else if (action === 'cancel')
        await ctx.orchestrator.stop(task.id, { taskId: task.id, expectedRevision: task.revision })
      else await ctx.orchestrator.approve(task.id, decisionFor(task))
      expect(saved).toBe(action === 'approve' ? 1 : 0)
    }
  )

  it('rejecting clears the approval card and leaves the target untouched', async () => {
    const ctx = setup()
    const task = await ctx.orchestrator.startTask(ctx.input())
    const decision = decisionFor(task)
    const rejected = await ctx.orchestrator.reject(task.id, decision)

    expect(rejected.state).toBe('rejected')
    expect(rejected.error?.code).toBe('approval_rejected')
    expect(rejected.pendingApproval).toBeUndefined()
    expect(fs.existsSync(path.join(ctx.targetRoot, 'report.md'))).toBe(false)
    await expect(ctx.orchestrator.approve(task.id, decision)).rejects.toMatchObject({ code: 'approval_replayed' })
    expect(fs.readdirSync(ctx.stagingParent)).toEqual([])
  })

  it('refuses a stale revision and a mismatched approval id without changing state', async () => {
    const ctx = setup()
    const task = await ctx.orchestrator.startTask(ctx.input())

    await expect(
      ctx.orchestrator.approve(task.id, { ...decisionFor(task), expectedRevision: task.revision - 1 })
    ).rejects.toMatchObject({ code: 'approval_stale' })
    await expect(
      ctx.orchestrator.approve(task.id, { ...decisionFor(task), approvalId: 'other-approval' })
    ).rejects.toMatchObject({ code: 'approval_mismatch' })
    const unchanged = ctx.store.getTask(task.id)!
    expect(unchanged.state).toBe('awaitingApproval')
    expect(unchanged.revision).toBe(task.revision)
    expect(fs.existsSync(path.join(ctx.targetRoot, 'report.md'))).toBe(false)

    const done = await ctx.orchestrator.approve(task.id, decisionFor(task))
    expect(done.state).toBe('succeeded')
  })

  it('refuses to silently overwrite a target that changed after approval was issued', async () => {
    const ctx = setup()
    const task = await ctx.orchestrator.startTask(ctx.input())
    fs.writeFileSync(path.join(ctx.targetRoot, 'report.md'), 'user edit', 'utf8')

    const outcome = await ctx.orchestrator.approve(task.id, decisionFor(task))
    expect(outcome.state).toBe('failed')
    expect(outcome.error?.code).toBe('target_changed')
    expect(fs.readFileSync(path.join(ctx.targetRoot, 'report.md'), 'utf8')).toBe('user edit')
    expect(fs.readdirSync(ctx.stagingParent)).toEqual([])
  })

  it('fails with input_changed when a source file changes after approval', async () => {
    const ctx = setup()
    const task = await ctx.orchestrator.startTask(ctx.input())
    fs.appendFileSync(path.join(ctx.sourceDir, 'a.md'), '\n- [ ] Added later 999\n', 'utf8')

    const outcome = await ctx.orchestrator.approve(task.id, decisionFor(task))
    expect(outcome.state).toBe('failed')
    expect(outcome.error?.code).toBe('input_changed')
    expect(fs.existsSync(path.join(ctx.targetRoot, 'report.md'))).toBe(false)
  })
})

describe('TaskWorkbenchOrchestrator stop and interruption', () => {
  it('cancels during preflight without staging or dispatching a turn', async () => {
    const ctx = setup()
    const pending = ctx.orchestrator.startTask(ctx.input())
    const [task] = ctx.store.listTasks()
    expect(task.state).toBe('preparing')
    expect(ctx.orchestrator.hasActiveWork()).toBe(true)
    await ctx.orchestrator.stop(task.id, { taskId: task.id, expectedRevision: task.revision })
    expect((await pending).state).toBe('cancelled')
    expect(ctx.fake.started).toHaveLength(0)
    expect(ctx.orchestrator.hasActiveWork()).toBe(false)
  })

  it('closes a session arriving after stop without sending any input', async () => {
    const ctx = setup()
    const held = Promise.withResolvers<void>()
    const start = ctx.fake.transport.startSession
    ctx.fake.transport.startSession = async (input) => {
      const session = await start(input)
      await held.promise
      return session
    }
    const pending = ctx.orchestrator.startTask(ctx.input())
    await waitFor(() => ctx.fake.sessions[0])
    const [task] = ctx.store.listTasks()
    await ctx.orchestrator.stop(task.id, { taskId: task.id, expectedRevision: task.revision })
    held.resolve()
    expect((await pending).state).toBe('cancelled')
    expect(ctx.fake.sessions[0].turns).toEqual([])
    expect(ctx.fake.sessions[0].closed).toBe(1)
    expect(ctx.bridge.activeLeaseKeys).toEqual([])
    expect(ctx.orchestrator.hasActiveWork()).toBe(false)
  })

  it('does not submit changed inputs when they change during preflight', async () => {
    const ctx = setup()
    const pending = ctx.orchestrator.startTask(ctx.input())
    fs.appendFileSync(path.join(ctx.sourceDir, 'a.md'), 'new input')
    expect((await pending).error?.code).toBe('input_changed')
    expect(ctx.fake.started).toHaveLength(0)
    expect(fs.readdirSync(ctx.stagingParent)).toEqual([])
  })

  it('stops a running task: late tool events and drafts are ignored, nothing is committed', async () => {
    let releaseTurn!: () => void
    let signalStarted!: () => void
    const turnStarted = new Promise<void>((resolve) => {
      signalStarted = resolve
    })
    const gate = new Promise<void>((resolve) => {
      releaseTurn = resolve
    })
    let emittedLate = false
    const ctx = setup([
      async (_prompt, onEvent) => {
        signalStarted()
        await gate
        onEvent({ kind: 'tool', summary: 'late write', tool: { name: 'write_file', status: 'completed' } })
        emittedLate = true
        return { draft: GOLDEN }
      }
    ])

    const startPromise = ctx.orchestrator.startTask(ctx.input())
    await turnStarted
    const taskId = (await waitFor(() => ctx.store.listTasks()[0])).id
    const running = await waitFor(() => {
      const current = ctx.store.getTask(taskId)
      return current?.state === 'running' ? current : undefined
    })

    const stopped = await ctx.orchestrator.stop(taskId, { taskId, expectedRevision: running.revision })
    expect(stopped.state).toBe('cancelled')
    releaseTurn()
    const after = await startPromise
    expect(after.state).toBe('cancelled')
    expect(emittedLate).toBe(true)
    expect(ctx.fake.sessions[0].cancelled).toBe(1)

    const events = ctx.store.readEvents(taskId)
    const cancelIndex = events.findIndex((event) => event.type === 'state.changed' && event.payload.to === 'cancelling')
    expect(cancelIndex).toBeGreaterThan(-1)
    expect(events.slice(cancelIndex).some((event) => event.type === 'tool.event')).toBe(false)
    expect(events.some((event) => event.type === 'validation.result')).toBe(false)
    expect(events.some((event) => event.type === 'approval.requested')).toBe(false)
    expect(events.some((event) => event.type === 'commit.intent')).toBe(false)
    expect(fs.existsSync(path.join(ctx.targetRoot, 'report.md'))).toBe(false)
  })

  it('stops a task waiting for approval and refuses the old approval afterwards', async () => {
    const ctx = setup()
    const task = await ctx.orchestrator.startTask(ctx.input())
    const decision = decisionFor(task)

    const stopped = await ctx.orchestrator.stop(task.id, { taskId: task.id, expectedRevision: task.revision })
    expect(stopped.state).toBe('cancelled')
    const current = ctx.store.getTask(task.id)!
    expect(current.pendingApproval).toBeUndefined()
    expect(fs.readdirSync(ctx.stagingParent)).toEqual([])
    await expect(ctx.orchestrator.approve(task.id, decision)).rejects.toMatchObject({ code: 'task_terminal' })
    expect(fs.existsSync(path.join(ctx.targetRoot, 'report.md'))).toBe(false)
  })

  it('marks a task failed when the runtime process exits mid-turn', async () => {
    const ctx = setup([
      () => {
        throw new Error('process exited with code 1')
      }
    ])
    const task = await ctx.orchestrator.startTask(ctx.input())
    expect(task.state).toBe('failed')
    expect(task.error?.code).toBe('process_exited')
    expect(task.pendingApproval).toBeUndefined()
    expect(fs.existsSync(path.join(ctx.targetRoot, 'report.md'))).toBe(false)
    expect(fs.readdirSync(ctx.stagingParent)).toEqual([])
  })

  it('stops immediately without starting a session when preflight reports the gateway offline', async () => {
    const ctx = setup([], { probe: false })
    const task = await ctx.orchestrator.startTask(ctx.input())
    expect(task.state).toBe('failed')
    expect(task.error?.code).toBe('gateway_offline')
    expect(ctx.fake.started).toHaveLength(0)
    expect(task.pendingApproval).toBeUndefined()
    expect(fs.readdirSync(ctx.stagingParent)).toEqual([])
  })

  it('refuses to start a real executor session without isolation proofs', async () => {
    const ctx = setup([], { synthetic: false })
    const task = await ctx.orchestrator.startTask(ctx.input())
    expect(task.state).toBe('failed')
    expect(task.error?.code).toBe('isolation_unverified')
    expect(ctx.fake.started).toHaveLength(0)
    expect(task.pendingApproval).toBeUndefined()
    expect(fs.readdirSync(ctx.stagingParent)).toEqual([])
  })
})

describe('TaskWorkbenchOrchestrator restart reconciliation', () => {
  async function fabricate(ctx: ReturnType<typeof setup>, requestId: string): Promise<TaskRecord> {
    const task = await ctx.orchestrator.startTask(ctx.input({ requestId }))
    expect(task.state).toBe('awaitingApproval')
    const approval = task.pendingApproval!
    return appendRaw(ctx.store, task.id, [
      {
        seq: task.lastSeq + 1,
        type: 'approval.resolved',
        payload: { approvalId: approval.approvalId, approved: true }
      },
      { seq: task.lastSeq + 2, type: 'state.changed', payload: { from: 'awaitingApproval', to: 'committing' } },
      {
        seq: task.lastSeq + 3,
        type: 'commit.intent',
        payload: {
          approvalId: approval.approvalId,
          targetPath: 'report.md',
          candidateHash: approval.candidateHash,
          baseHash: approval.baseHash
        }
      }
    ])
  }

  it('reconciles a crash during commit from disk without rewriting', async () => {
    const ctx = setup()
    const committedTask = await fabricate(ctx, 'req-committed')
    const notCommittedTask = await fabricate(ctx, 'req-not-committed')
    const manualTask = await fabricate(ctx, 'req-manual')

    // Restart: a brand-new process with only the persisted store.
    const targets: Record<string, string> = {
      'req-committed': path.join(ctx.targetRoot, 'committed-case'),
      'req-not-committed': path.join(ctx.targetRoot, 'not-committed-case'),
      'req-manual': path.join(ctx.targetRoot, 'manual-case')
    }
    for (const dir of Object.values(targets)) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(targets['req-committed'], 'report.md'), GOLDEN, 'utf8')
    fs.writeFileSync(path.join(targets['req-manual'], 'report.md'), 'someone else wrote this', 'utf8')

    const freshStore = new TaskEventStore({ baseDir: ctx.storeDir })
    const freshBridge = new TaskAcpBridge({
      transport: ctx.fake.transport,
      probeGateway: { probe: async () => true }
    })
    const fresh = new TaskWorkbenchOrchestrator({
      store: freshStore,
      bridge: freshBridge,
      stagingParent: ctx.stagingParent,
      syntheticTransport: true,
      targetRootForTask: (task) => targets[task.requestId]
    })

    const reconciled = await fresh.reconcileAfterRestart()

    // 1) Rename landed before the crash: complete the task from disk, no rewrite.
    const first = reconciled.find((task) => task.id === committedTask.id)!
    expect(first.state).toBe('succeeded')
    expect(first.artifact?.sha256).toBe(hashContent(GOLDEN))
    // 2) Target never written: fail as not committed and leave the disk alone.
    const second = reconciled.find((task) => task.id === notCommittedTask.id)!
    expect(second.state).toBe('failed')
    expect(second.error?.code).toBe('write_failed')
    expect(fs.readdirSync(targets['req-not-committed'])).toEqual([])
    // 3) Unrelated content: manual check required, content untouched.
    const third = reconciled.find((task) => task.id === manualTask.id)!
    expect(third.state).toBe('failed')
    expect(third.error?.code).toBe('write_failed')
    expect(fs.readFileSync(path.join(targets['req-manual'], 'report.md'), 'utf8')).toBe('someone else wrote this')
  })

  it('uses the recorded destination for crash recovery even when the application directory differs', async () => {
    const ctx = setup()
    const task = await fabricate(ctx, 'recovery')
    fs.writeFileSync(path.join(ctx.targetRoot, 'report.md'), GOLDEN)
    const fresh = new TaskWorkbenchOrchestrator({
      store: ctx.store,
      bridge: ctx.bridge,
      stagingParent: ctx.stagingParent
    })
    const [result] = await fresh.reconcileAfterRestart()
    expect(result.state).toBe('succeeded')
    expect(verifiedArtifactPath(ctx.store, task.id)).toBe(path.join(ctx.targetRoot, 'report.md'))
    expect(ctx.store.getApprovalContext(task.id)).toBeUndefined()
    expect(fs.readdirSync(ctx.stagingParent)).toEqual([])
  })

  it('marks tasks left mid-run after restart as interrupted', async () => {
    const ctx = setup()
    const workspaceId = hashContent(fs.realpathSync.native(ctx.sourceDir))
    const { task } = ctx.store.createTask({
      id: 'task-left-running',
      requestId: 'req-running',
      sessionId: 'session-record-1',
      workspaceId,
      runtime: 'hermes',
      model: 'deepseek-v4.1-flash',
      prompt: 'paused mid run'
    })
    ctx.store.saveTargetRoot(task.id, ctx.sourceDir)
    appendRaw(ctx.store, task.id, [
      {
        seq: 1,
        type: 'task.created',
        payload: {
          requestId: 'req-running',
          sessionId: 'session-record-1',
          workspaceId,
          runtime: 'hermes',
          model: 'deepseek-v4.1-flash',
          inputHashes: [
            { name: 'a.md', sha256: hashContent(SOURCE_A) },
            { name: 'b.md', sha256: hashContent(SOURCE_B) }
          ]
        }
      },
      { seq: 2, type: 'state.changed', payload: { from: 'queued', to: 'preparing' } },
      { seq: 3, type: 'state.changed', payload: { from: 'preparing', to: 'running' } }
    ])
    expect(() => inspectInterruptedTask(ctx.store, task.id)).toThrow()
    const reconciled = await ctx.orchestrator.reconcileAfterRestart()
    const interrupted = reconciled.find((item) => item.id === task.id)!
    expect(interrupted.state).toBe('interrupted')
    expect(interrupted.pendingApproval).toBeUndefined()
    fs.writeFileSync(path.join(ctx.sourceDir, 'a.md'), 'edited')
    fs.unlinkSync(path.join(ctx.sourceDir, 'b.md'))
    fs.writeFileSync(path.join(ctx.sourceDir, 'new.md'), 'not selected')
    expect(inspectInterruptedTask(ctx.store, task.id).files).toEqual([
      { name: 'a.md', before: hashContent(SOURCE_A), current: hashContent('edited') },
      { name: 'b.md', before: hashContent(SOURCE_B), current: null }
    ])
    ctx.store.saveTargetRoot(task.id, ctx.targetRoot)
    expect(() => inspectInterruptedTask(ctx.store, task.id)).toThrow()
    expect(fs.existsSync(path.join(ctx.targetRoot, 'report.md'))).toBe(false)
  })

  it('does not open a session when reviewed inputs change before resubmission', async () => {
    const ctx = setup()
    const result = await ctx.orchestrator.startTask({
      ...ctx.input(),
      expectedInputHashes: [hashContent('old'), hashContent(SOURCE_B)]
    })
    expect(result.error?.code).toBe('input_changed')
    expect(ctx.fake.started).toHaveLength(0)
  })

  it('reissues and revalidates a pending approval after restart, invalidating the old approval', async () => {
    const ctx = setup()
    const original = await ctx.orchestrator.startTask(ctx.input())
    expect(original.state).toBe('awaitingApproval')
    const oldApproval = original.pendingApproval!
    expect(fs.existsSync(path.join(ctx.targetRoot, 'report.md'))).toBe(false)

    const freshStore = new TaskEventStore({ baseDir: ctx.storeDir })
    const freshBridge = new TaskAcpBridge({
      transport: ctx.fake.transport,
      probeGateway: { probe: async () => true }
    })
    const fresh = new TaskWorkbenchOrchestrator({
      store: freshStore,
      bridge: freshBridge,
      stagingParent: ctx.stagingParent,
      syntheticTransport: true
    })
    const reconciled = await fresh.reconcileAfterRestart()
    const reissued = reconciled.find((task) => task.id === original.id)!
    expect(reissued.state).toBe('awaitingApproval')
    expect(reissued.revision).toBe(original.revision + 1)
    expect(reissued.pendingApproval?.approvalId).not.toBe(oldApproval.approvalId)
    expect(reissued.pendingApproval?.revision).toBe(reissued.revision)
    const events = freshStore.readEvents(original.id)
    expect(events.at(-1)?.type).toBe('approval.requested')
    expect(
      events.some((event) => event.type === 'approval.requested' && event.payload.reason === 'restart_revalidation')
    ).toBe(true)
    expect(fs.existsSync(path.join(ctx.targetRoot, 'report.md'))).toBe(false)

    // The pre-restart approval id/revision must not be accepted.
    await expect(fresh.approve(original.id, decisionFor(original))).rejects.toMatchObject({
      code: 'approval_stale'
    })
    expect(fs.existsSync(path.join(ctx.targetRoot, 'report.md'))).toBe(false)

    const done = await fresh.approve(original.id, decisionFor(reissued))
    expect(done.state).toBe('succeeded')
    expect(fs.readFileSync(path.join(ctx.targetRoot, 'report.md'), 'utf8')).toBe(GOLDEN)
    expect(freshStore.getApprovalContext(original.id)).toBeUndefined()
  })

  it('recomputes the diff and base hash when the target changed during restart', async () => {
    const ctx = setup()
    const original = await ctx.orchestrator.startTask(ctx.input())
    expect(original.state).toBe('awaitingApproval')
    const oldApproval = original.pendingApproval!
    fs.writeFileSync(path.join(ctx.targetRoot, 'report.md'), 'written by someone else\n', 'utf8')

    const freshStore = new TaskEventStore({ baseDir: ctx.storeDir })
    const fresh = new TaskWorkbenchOrchestrator({
      store: freshStore,
      bridge: new TaskAcpBridge({
        transport: ctx.fake.transport,
        probeGateway: { probe: async () => true }
      }),
      stagingParent: ctx.stagingParent,
      syntheticTransport: true
    })
    const reconciled = await fresh.reconcileAfterRestart()
    const reissued = reconciled.find((task) => task.id === original.id)!
    expect(reissued.state).toBe('awaitingApproval')
    expect(reissued.pendingApproval?.approvalId).not.toBe(oldApproval.approvalId)
    expect(reissued.pendingApproval?.baseHash).not.toBe(oldApproval.baseHash)
    expect(reissued.pendingApproval?.diff).toContain('-written by someone else')
    expect(reissued.pendingApproval?.diff).toContain('+a.md: Check invoice 842')
    // Nothing is overwritten until the freshly issued approval is accepted.
    expect(fs.readFileSync(path.join(ctx.targetRoot, 'report.md'), 'utf8')).toBe('written by someone else\n')
    await expect(fresh.approve(original.id, decisionFor(original))).rejects.toMatchObject({ code: 'approval_stale' })
    const done = await fresh.approve(original.id, decisionFor(reissued))
    expect(done.state).toBe('succeeded')
    expect(fs.readFileSync(path.join(ctx.targetRoot, 'report.md'), 'utf8')).toBe(GOLDEN)
  })

  it('produces deterministic sequence numbers for a fresh store event helper', () => {
    const event = makeTaskEvent('task-1', 1, 'commit.result', {
      ok: false,
      targetPath: 'report.md',
      errorCode: 'write_failed'
    })
    expect(event.seq).toBe(1)
    expect(event.eventId).toBe('task-1:1')
  })
})
