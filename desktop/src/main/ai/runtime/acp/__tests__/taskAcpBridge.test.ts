import { describe, expect, it, vi } from 'vitest'

import type { TaskRuntimeId } from '@shared/ai/taskWorkbench'

import {
  TaskAcpBridge,
  classifyRuntimeFailure,
  type RuntimeTurnEvent,
  type StartSessionInput,
  type TaskAcpSession,
  type TaskAcpTransport
} from '../taskAcpBridge'

interface FakeSession extends TaskAcpSession {
  cancelled: number
  closed: number
}

function makeSession(
  id: string,
  behaviour?: {
    onTurn?: (prompt: string, onEvent: (event: RuntimeTurnEvent) => void) => Promise<{ draft?: string }>
    cancelHangs?: boolean
  }
): FakeSession {
  return {
    sessionId: id,
    cancelled: 0,
    closed: 0,
    async sendTurn(prompt, onEvent) {
      if (behaviour?.onTurn) return behaviour.onTurn(prompt, onEvent)
      onEvent({ kind: 'session', summary: 'session ready' })
      onEvent({ kind: 'tool', summary: 'Read inputs/a.md', tool: { name: 'read_file', status: 'completed' } })
      return { draft: 'a.md: Check invoice 842' }
    },
    async cancel() {
      this.cancelled += 1
      if (behaviour?.cancelHangs) return new Promise<void>(() => {})
    },
    async close() {
      this.closed += 1
    }
  }
}

function makeTransport(handler?: (input: StartSessionInput) => Promise<TaskAcpSession>) {
  const started: StartSessionInput[] = []
  const sessions: FakeSession[] = []
  const transport: TaskAcpTransport = {
    async startSession(input) {
      started.push(input)
      if (handler) return handler(input)
      const session = makeSession(`session-${started.length}`)
      sessions.push(session)
      return session
    }
  }
  return { transport, started, sessions }
}

const baseInput = {
  runtime: 'hermes' as TaskRuntimeId,
  model: 'deepseek-v4.1-flash',
  cwd: 'C:/staging/task-1',
  projectId: 'project-a',
  workspaceId: 'workspace-1'
}

describe('TaskAcpBridge preflight', () => {
  it('reports gateway offline when 8787 is unreachable and never starts a session', async () => {
    const { transport, started } = makeTransport()
    const bridge = new TaskAcpBridge({
      transport,
      probeGateway: { probe: async () => false }
    })
    const result = await bridge.preflight({ runtime: 'hermes', model: 'deepseek-v4.1-flash' })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe('gateway_offline')
      expect(result.message).toContain('127.0.0.1:8787')
    }
    expect(started).toHaveLength(0)
  })

  it('reports a short context window for Hermes but allows it for DSH', async () => {
    const { transport } = makeTransport()
    const bridge = new TaskAcpBridge({ transport })
    const hermes = await bridge.preflight({ runtime: 'hermes', model: 'qwen2.5-7b', contextWindow: 24_576 })
    expect(hermes.ok).toBe(false)
    if (!hermes.ok) expect(hermes.code).toBe('context_window_insufficient')

    const dsh = await bridge.preflight({ runtime: 'dsh', model: 'qwen2.5-7b', contextWindow: 24_576 })
    expect(dsh.ok).toBe(true)

    const large = await bridge.preflight({ runtime: 'hermes', model: 'qwen2.5-7b', contextWindow: 65_536 })
    expect(large.ok).toBe(true)
  })
})

describe('TaskAcpBridge session lifecycle', () => {
  it('maps upstream 11128/HTTP 400 start rejection without switching models', async () => {
    const { transport, started } = makeTransport(async () => {
      throw new Error('HTTP 400: upstream error 11128, channel not approved')
    })
    const bridge = new TaskAcpBridge({ transport })
    await expect(bridge.acquireSession(baseInput)).rejects.toMatchObject({ code: 'upstream_rejected' })
    expect(started.map((input) => input.model)).toEqual(['deepseek-v4.1-flash'])
    expect(bridge.activeLeaseKeys).toEqual([])
  })

  it('fails with start_timeout when session creation hangs, with no silent fallback', async () => {
    const { transport, started } = makeTransport(() => new Promise(() => {}))
    const bridge = new TaskAcpBridge({ transport, startTimeoutMs: 25 })
    await expect(bridge.acquireSession(baseInput)).rejects.toMatchObject({ code: 'start_timeout' })
    expect(started).toHaveLength(1)
  })

  it('reuses a lease for identical context and destroys it on model or workspace switch', async () => {
    const { transport, started, sessions } = makeTransport()
    const bridge = new TaskAcpBridge({ transport })
    const first = await bridge.acquireSession(baseInput)
    const again = await bridge.acquireSession({ ...baseInput })
    expect(again.session.sessionId).toBe(first.session.sessionId)
    expect(started).toHaveLength(1)

    const switched = await bridge.acquireSession({ ...baseInput, model: 'other-model' })
    expect(switched.session.sessionId).not.toBe(first.session.sessionId)
    expect(sessions[0].closed).toBe(1)
    expect(started.map((input) => input.model)).toEqual(['deepseek-v4.1-flash', 'other-model'])
    expect(bridge.activeLeaseKeys).toHaveLength(1)

    const moved = await bridge.acquireSession({ ...baseInput, model: 'other-model', workspaceId: 'workspace-2' })
    expect(moved.session.sessionId).not.toBe(switched.session.sessionId)
    expect(sessions[1].closed).toBe(1)
  })

  it('runs a turn and forwards session/tool events with the draft', async () => {
    const { transport } = makeTransport()
    const bridge = new TaskAcpBridge({ transport })
    const lease = await bridge.acquireSession(baseInput)
    const events: RuntimeTurnEvent[] = []
    const result = await bridge.runTurn(lease, 'Summarize', (event) => events.push(event))
    expect(result.ok).toBe(true)
    expect(result.sessionId).toBe('session-1')
    expect(result.draft).toBe('a.md: Check invoice 842')
    expect(events.map((event) => event.kind)).toContain('tool')
    expect(events.find((event) => event.kind === 'tool')?.tool).toEqual({ name: 'read_file', status: 'completed' })
  })

  it('classifies process exit and timeout during a turn', async () => {
    const exitTransport = makeTransport(async () =>
      makeSession('exit', {
        onTurn: async () => {
          throw new Error('ACP connection closed')
        }
      })
    ).transport
    const exitBridge = new TaskAcpBridge({ transport: exitTransport })
    const exitLease = await exitBridge.acquireSession(baseInput)
    const exited = await exitBridge.runTurn(exitLease, 'go')
    expect(exited.ok).toBe(false)
    expect(exited.code).toBe('process_exited')
    expect(exitBridge.activeLeaseKeys).toEqual([])

    const hangSession = makeSession('hang', { onTurn: () => new Promise(() => {}) })
    const hangTransport = makeTransport(async () => hangSession).transport
    const hangBridge = new TaskAcpBridge({ transport: hangTransport, turnTimeoutMs: 20, cancelGraceMs: 15 })
    const hangLease = await hangBridge.acquireSession(baseInput)
    const timedOut = await hangBridge.runTurn(hangLease, 'go')
    expect(timedOut.ok).toBe(false)
    expect(timedOut.code).toBe('timeout')
    expect(hangSession.cancelled).toBeGreaterThanOrEqual(1)
  })

  it('bounded cancel reclaims a session whose cancel acknowledgement hangs', async () => {
    const stuck = makeSession('stuck', { cancelHangs: true })
    const { transport } = makeTransport(async () => stuck)
    const bridge = new TaskAcpBridge({ transport, cancelGraceMs: 20 })
    const lease = await bridge.acquireSession(baseInput)
    const result = await bridge.cancelLease(lease)
    expect(result).toEqual({ cancelled: true, reclaimed: true })
    expect(stuck.closed).toBe(1)
    expect(bridge.activeLeaseKeys).toEqual([])

    // late turn on a dead lease must not touch the transport
    const late = await bridge.runTurn(lease, 'late')
    expect(late.ok).toBe(false)
    expect(late.code).toBe('process_exited')

    // idempotent second cancel
    expect(await bridge.cancelLease(lease)).toEqual({ cancelled: true, reclaimed: false })
  })

  it('cooperative cancel marks the lease dead and reclaimAll closes the rest', async () => {
    const { transport, sessions } = makeTransport()
    const bridge = new TaskAcpBridge({ transport })
    const lease = await bridge.acquireSession(baseInput)
    expect(await bridge.cancelLease(lease)).toEqual({ cancelled: true, reclaimed: false })
    expect(sessions[0].cancelled).toBe(1)
    expect(bridge.activeLeaseKeys).toEqual([])

    const second = await bridge.acquireSession(baseInput)
    await bridge.reclaimAll()
    expect(bridge.activeLeaseKeys).toEqual([])
    expect(second.session.sessionId).toBeTruthy()
  })

  it('classifyRuntimeFailure keeps upstream, exit, context and network signals distinct', () => {
    expect(classifyRuntimeFailure(new Error('HTTP 400 11128')).code).toBe('upstream_rejected')
    expect(classifyRuntimeFailure(new Error('ACP connection closed')).code).toBe('process_exited')
    expect(classifyRuntimeFailure(new Error('maximum context length exceeded')).code).toBe(
      'context_window_insufficient'
    )
    expect(classifyRuntimeFailure(new Error('fetch failed ECONNREFUSED')).code).toBe('gateway_offline')
    expect(classifyRuntimeFailure(new Error('something odd')).code).toBe('runtime_unavailable')
    vi.restoreAllMocks()
  })
})

it('reclaims sessions that finish starting after the timeout', async () => {
  const held = Promise.withResolvers<TaskAcpSession>()
  const { transport } = makeTransport(() => held.promise)
  const bridge = new TaskAcpBridge({transport, startTimeoutMs: 10})
  await expect(bridge.acquireSession(baseInput)).rejects.toMatchObject({code:'start_timeout'})
  const session = makeSession('late')
  held.resolve(session)
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(session.closed).toBe(1)
  expect(bridge.activeLeaseKeys).toEqual([])
})
