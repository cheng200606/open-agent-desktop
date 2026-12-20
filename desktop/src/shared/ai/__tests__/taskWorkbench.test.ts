import { describe, expect, it } from 'vitest'

import {
  MAX_VALIDATION_ATTEMPTS,
  TASK_TRANSITIONS,
  TERMINAL_TASK_STATES,
  applyTaskEvent,
  buildUnifiedDiff,
  canRequestCorrection,
  canTransitionTask,
  createInitialTaskRecord,
  isTaskWorkbenchEnabled,
  makeTaskEvent,
  readTaskWorkbenchFlag,
  replayTaskEvents,
  type TaskEvent,
  type TaskRecord,
  type TaskState
} from '../taskWorkbench'
import { buildReplayEvents, replayInitialRecord } from '../taskWorkbenchReplay'

function newRecord(): TaskRecord {
  return createInitialTaskRecord({
    id: 't1',
    requestId: 'req-1',
    sessionId: 's1',
    workspaceId: 'w1',
    runtime: 'hermes',
    model: 'deepseek-v4.1-flash',
    timestamp: '2026-12-20T00:00:00.000Z'
  })
}

describe('taskWorkbench contract', () => {
  it('freezes the state transition table and forbids leaving terminal states', () => {
    expect(TASK_TRANSITIONS.queued).toEqual(['preparing', 'cancelling', 'failed', 'interrupted'])
    expect(canTransitionTask('running', 'cancelling')).toBe(true)
    expect(canTransitionTask('cancelling', 'cancelled')).toBe(true)
    expect(canTransitionTask('running', 'validating')).toBe(true)
    expect(canTransitionTask('validating', 'running')).toBe(true)
    expect(canTransitionTask('awaitingApproval', 'committing')).toBe(true)
    expect(canTransitionTask('awaitingApproval', 'rejected')).toBe(true)
    expect(canTransitionTask('committing', 'awaitingApproval')).toBe(false)
    for (const terminal of TERMINAL_TASK_STATES) {
      for (const state of Object.keys(TASK_TRANSITIONS) as TaskState[]) {
        expect(canTransitionTask(terminal, state)).toBe(false)
      }
    }
  })

  it('allows at most one correction after validation', () => {
    expect(canRequestCorrection({ state: 'validating', attempt: 0 })).toBe(true)
    expect(canRequestCorrection({ state: 'validating', attempt: 1 })).toBe(false)
    expect(canRequestCorrection({ state: 'validating', attempt: MAX_VALIDATION_ATTEMPTS })).toBe(false)
    expect(canRequestCorrection({ state: 'running', attempt: 0 })).toBe(false)
  })

  it('feature flag defaults on and turns off explicitly', () => {
    expect(isTaskWorkbenchEnabled({})).toBe(true)
    expect(readTaskWorkbenchFlag('1')).toBe(true)
    expect(readTaskWorkbenchFlag('0')).toBe(false)
    expect(readTaskWorkbenchFlag(' false ')).toBe(false)
    expect(readTaskWorkbenchFlag('off')).toBe(false)
    expect(isTaskWorkbenchEnabled({ CS_TASK_WORKBENCH: '0' })).toBe(false)
  })

  it('applies sequential events and ignores duplicates, gaps and stale ids', () => {
    let task = newRecord()
    const created = makeTaskEvent('t1', 1, 'task.created', {
      requestId: 'req-1',
      sessionId: 's1',
      workspaceId: 'w1',
      runtime: 'hermes',
      model: 'deepseek-v4.1-flash',
      inputHashes: [{ name: 'a.md', sha256: 'x' }]
    })
    expect(applyTaskEvent(task, created).status).toBe('applied')
    task = applyTaskEvent(task, created).task
    expect(task.lastSeq).toBe(1)
    expect(task.inputHashes).toEqual([{ name: 'a.md', sha256: 'x' }])

    // duplicate seq
    const dup = applyTaskEvent(task, created)
    expect(dup.status).toBe('duplicate')
    expect(dup.task).toBe(task)

    // gap: seq 3 arrives before 2
    const toPreparing = makeTaskEvent('t1', 2, 'state.changed', { from: 'queued', to: 'preparing' })
    const toRunning = makeTaskEvent('t1', 3, 'state.changed', { from: 'preparing', to: 'running' })
    const gap = applyTaskEvent(task, toRunning)
    expect(gap.status).toBe('gap')
    expect(gap.status === 'gap' && gap.missingFrom).toBe(2)

    task = applyTaskEvent(task, toPreparing).task
    task = applyTaskEvent(task, toRunning).task
    expect(task.state).toBe('running')
    expect(task.revision).toBe(2)

    // wrong task
    const other = makeTaskEvent('t2', 4, 'runtime.event', { kind: 'status', summary: 'x' })
    expect(applyTaskEvent(task, other).status).toBe('stale')
  })

  it('keeps terminal state against late events, including duplicate seq gaps', () => {
    const input = { scenario: 'reject' as const }
    let task = replayInitialRecord(input)
    const events = buildReplayEvents(input)
    for (const event of events) {
      const result = applyTaskEvent(task, event)
      expect(result.status).toBe('applied')
      task = result.task
    }
    expect(task.state).toBe('rejected')
    expect(task.error?.code).toBe('approval_rejected')
    const lastSeq = task.lastSeq
    const late = makeTaskEvent('t1', lastSeq + 1, 'commit.result', { ok: true, targetPath: 'report.md', sha256: 'x' })
    const lateResult = applyTaskEvent(task, late)
    expect(lateResult.status).toBe('stale')
    expect(lateResult.task.state).toBe('rejected')
    expect(lateResult.task.lastSeq).toBe(lastSeq)
  })

  it('replays happy path to succeeded with artifact hash', () => {
    const input = { scenario: 'happy' as const }
    const task = replayTaskEvents(replayInitialRecord(input), buildReplayEvents(input))
    expect(task.state).toBe('succeeded')
    expect(task.artifact?.name).toBe('report.md')
    expect(task.pendingApproval).toBeUndefined()
    expect(task.revision).toBeGreaterThanOrEqual(5)
  })

  it('replays shuffled and duplicated event logs to the same record', () => {
    const input = { scenario: 'validation-retry' as const }
    const events = buildReplayEvents(input)
    const clean = replayTaskEvents(replayInitialRecord(input), events)
    const noisy: TaskEvent[] = [...events, events[0], events[2], events[3]]
    // move seq 2 behind seq 3 so the first pass sees a gap
    const shuffled = [noisy[0], noisy[2], noisy[1], ...noisy.slice(3)]
    const replayed = replayTaskEvents(replayInitialRecord(input), shuffled)
    expect(replayed.state).toBe('succeeded')
    expect(replayed.revision).toBe(clean.revision)
    expect(replayed.lastSeq).toBe(clean.lastSeq)
  })

  it('replay scenarios cover retry, cancel, process exit and timeout', () => {
    const retry = replayTaskEvents(
      replayInitialRecord({ scenario: 'validation-retry' }),
      buildReplayEvents({ scenario: 'validation-retry' })
    )
    expect(retry.state).toBe('succeeded')

    const cancel = replayTaskEvents(
      replayInitialRecord({ scenario: 'cancel' }),
      buildReplayEvents({ scenario: 'cancel' })
    )
    expect(cancel.state).toBe('cancelled')

    const exit = replayTaskEvents(
      replayInitialRecord({ scenario: 'process-exit' }),
      buildReplayEvents({ scenario: 'process-exit' })
    )
    expect(exit.state).toBe('failed')
    expect(exit.error?.code).toBe('process_exited')

    const timeout = replayTaskEvents(
      replayInitialRecord({ scenario: 'timeout' }),
      buildReplayEvents({ scenario: 'timeout' })
    )
    expect(timeout.state).toBe('failed')
    expect(timeout.error?.code).toBe('timeout')
  })

  it('builds a unified diff for new and existing files', () => {
    expect(buildUnifiedDiff('report.md', null, 'a\nb')).toBe(
      ['--- /dev/null', '+++ b/report.md', '@@ -0,0 +1,2 @@', '+a', '+b'].join('\n')
    )
    expect(buildUnifiedDiff('report.md', 'old', 'new')).toContain('-old\n+new')
  })
})
