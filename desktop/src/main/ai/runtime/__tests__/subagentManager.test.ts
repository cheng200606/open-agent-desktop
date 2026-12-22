import { describe, expect, it, vi } from 'vitest'

import { aggregateSubagentResults, type SubagentResult, type SubagentSpec } from '@shared/ai/runtime/subagent'

import { SubagentManager, type SubagentEvent, type SubagentRunner } from '../subagentManager'

function spec(id: string, overrides: Partial<SubagentSpec> = {}): SubagentSpec {
  return { id, title: `Task ${id}`, goal: `Investigate ${id}`, readOnly: true, ...overrides }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const okRunner: SubagentRunner = async ({ spec: current }) => ({ ok: true, summary: `done ${current.id}` })

describe('SubagentManager (Phase 5 read-only parallel subagents)', () => {
  it('bounds concurrency to maxConcurrency and actually runs subagents in parallel', async () => {
    let active = 0
    let maxActive = 0
    const started: string[] = []
    const bothStarted = deferred()
    const manager = new SubagentManager({
      maxConcurrency: 2,
      runner: async ({ spec: current }) => {
        active += 1
        maxActive = Math.max(maxActive, active)
        started.push(current.id)
        if (started.length === 2) bothStarted.resolve()
        await bothStarted.promise
        await delay(5)
        active -= 1
        return { ok: true, summary: current.id }
      }
    })

    const result = await manager.runBatch(['a', 'b', 'c', 'd', 'e'].map((id) => spec(id)))

    expect(maxActive).toBe(2)
    expect(started).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(result.status).toBe('completed')
    expect(result.results.map((item) => item.id)).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('returns results in input order even when subagents finish out of order', async () => {
    const manager = new SubagentManager({
      maxConcurrency: 3,
      runner: async ({ spec: current }) => {
        await delay((7 - Number(current.id)) * 5)
        return { ok: true, summary: `finished ${current.id}` }
      }
    })

    const result = await manager.runBatch(['1', '2', '3', '4', '5', '6'].map((id) => spec(id)))

    expect(result.status).toBe('completed')
    expect(result.results.map((item) => item.id)).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(result.results.map((item) => item.summary)).toEqual([
      'finished 1',
      'finished 2',
      'finished 3',
      'finished 4',
      'finished 5',
      'finished 6'
    ])
  })

  it('times out only the slow subagent, aborts its signal and leaves others untouched', async () => {
    const signals: Record<string, AbortSignal> = {}
    const manager = new SubagentManager({
      maxConcurrency: 2,
      runner: ({ spec: current, signal }) => {
        signals[current.id] = signal
        if (current.id === 'slow') return new Promise(() => {})
        return Promise.resolve({ ok: true, summary: 'fast finished' })
      }
    })

    const result = await manager.runBatch([spec('slow', { timeoutMs: 20 }), spec('fast')])

    expect(result.results[0].status).toBe('timeout')
    expect(result.results[0].error).toContain('20')
    expect(result.results[1].status).toBe('completed')
    expect(signals.slow.aborted).toBe(true)
    expect(signals.fast.aborted).toBe(false)
    expect(result.status).toBe('partial')
    expect(result.counts).toEqual({ total: 2, completed: 1, failed: 0, timeout: 1, cancelled: 0, rejected: 0 })
  })

  it('applies the manager default timeout when a spec does not set one', async () => {
    const manager = new SubagentManager({ defaultTimeoutMs: 15, runner: () => new Promise(() => {}) })
    const result = await manager.runBatch([spec('idle')])
    expect(result.results[0].status).toBe('timeout')
    expect(result.results[0].error).toContain('15ms')
    expect(result.status).toBe('failed')
  })

  it('cancels running and unstarted subagents when the external signal aborts', async () => {
    const controller = new AbortController()
    const started: string[] = []
    const firstStarted = deferred()
    const manager = new SubagentManager({
      maxConcurrency: 1,
      runner: ({ spec: current, signal }) => {
        started.push(current.id)
        if (current.id === 'a') firstStarted.resolve()
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted by test')))
        })
      }
    })

    const pending = manager.runBatch([spec('a'), spec('b'), spec('c')], { signal: controller.signal })
    await firstStarted.promise
    controller.abort()
    const result = await pending

    expect(started).toEqual(['a'])
    expect(result.status).toBe('cancelled')
    expect(result.results.map((item) => item.status)).toEqual(['cancelled', 'cancelled', 'cancelled'])
    expect(result.counts.cancelled).toBe(3)
    expect(result.results[0].error).toContain('cancelled')
    expect(result.results[2].error).toContain('before start')
  })

  it('marks every subagent cancelled and never calls the runner for a pre-aborted signal', async () => {
    const controller = new AbortController()
    controller.abort()
    const runner = vi.fn(okRunner)
    const manager = new SubagentManager({ runner })

    const result = await manager.runBatch([spec('a'), spec('b')], { signal: controller.signal })

    expect(runner).not.toHaveBeenCalled()
    expect(result.status).toBe('cancelled')
    expect(result.results.map((item) => item.status)).toEqual(['cancelled', 'cancelled'])
  })

  it('isolates failures and throws, marking the batch partial with errors preserved', async () => {
    const manager = new SubagentManager({
      maxConcurrency: 2,
      runner: async ({ spec: current }) => {
        if (current.id === 'throws') throw new Error('runner exploded')
        if (current.id === 'fails') return { ok: false, error: 'model refused', summary: 'partial note' }
        if (current.id === 'fails-silently') return { ok: false }
        return { ok: true, summary: 'all good' }
      }
    })

    const result = await manager.runBatch([spec('throws'), spec('fails'), spec('fails-silently'), spec('ok')])

    expect(result.status).toBe('partial')
    expect(result.counts).toEqual({ total: 4, completed: 1, failed: 3, timeout: 0, cancelled: 0, rejected: 0 })
    expect(result.results.map((item) => item.status)).toEqual(['failed', 'failed', 'failed', 'completed'])
    expect(result.results[0].error).toBe('runner exploded')
    expect(result.results[1].error).toBe('model refused')
    expect(result.results[2].error).toBe('Subagent reported failure')
    expect(result.results[1].summary).toBeUndefined()
    expect(result.results[3].summary).toBe('all good')
    expect(result.aggregateSummary).toContain('[failed] throws (Task throws): runner exploded')
    expect(result.aggregateSummary).toContain('[completed] ok (Task ok): all good')
    expect(result.aggregateSummary).not.toContain('[completed] fails')
  })

  it('marks the batch failed when every subagent fails', async () => {
    const manager = new SubagentManager({
      runner: async ({ spec: current }) => {
        throw new Error(`nope ${current.id}`)
      }
    })
    const result = await manager.runBatch([spec('a'), spec('b')])
    expect(result.status).toBe('failed')
    expect(result.counts.failed).toBe(2)
    expect(result.aggregateSummary.split('\n')).toHaveLength(2)
  })

  it('rejects forbidden-category subagents without invoking the runner', async () => {
    const runner = vi.fn(okRunner)
    const manager = new SubagentManager({ runner })

    const result = await manager.runBatch([spec('wipe', { category: 'os-format' })])

    expect(runner).not.toHaveBeenCalled()
    expect(result.results[0].status).toBe('rejected')
    expect(result.results[0].error).toContain('forbid')
    expect(result.results[0].error).toContain('os-format')
    expect(result.status).toBe('failed')
    expect(result.counts.rejected).toBe(1)
  })

  it('rejects work that would require approval instead of silently running it', async () => {
    const runner = vi.fn(okRunner)
    const manager = new SubagentManager({ runner })

    const result = await manager.runBatch([
      spec('undeclared', { readOnly: undefined }),
      spec('writable', { readOnly: false }),
      spec('desktop', { source: 'computer-use' }),
      spec('pushy', { category: 'git-push' }),
      spec('allowed')
    ])

    expect(runner).toHaveBeenCalledTimes(1)
    expect(runner.mock.calls[0][0].spec.id).toBe('allowed')
    expect(result.results.map((item) => item.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
      'rejected',
      'completed'
    ])
    expect(result.results[0].error).toContain('ask')
    expect(result.status).toBe('partial')
    expect(result.counts.rejected).toBe(4)
  })

  it('rejects invalid specs before running anything', async () => {
    const runner = vi.fn(okRunner)
    const manager = new SubagentManager({ runner })

    await expect(manager.runBatch([])).rejects.toThrow(/at least one spec/)
    await expect(manager.runBatch([spec('a'), spec('a')])).rejects.toThrow(/Duplicate subagent id: a/)
    await expect(manager.runBatch([spec('  ')])).rejects.toThrow(/non-empty id/)
    await expect(manager.runBatch([spec('a', { goal: '   ' })])).rejects.toThrow(/non-empty goal/)
    await expect(manager.runBatch([spec('a'), spec('a', { goal: 'other' })])).rejects.toThrow(/Duplicate/)
    expect(runner).not.toHaveBeenCalled()
  })

  it('cancels an active batch by id and reports unknown or finished batches as false', async () => {
    const started = deferred()
    const manager = new SubagentManager({
      maxConcurrency: 1,
      generateBatchId: () => 'batch-fixed',
      runner: ({ signal }) => {
        started.resolve()
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('cancelled')))
        })
      }
    })

    const pending = manager.runBatch([spec('a'), spec('b')])
    await started.promise
    expect(manager.cancelBatch('batch-fixed')).toBe(true)
    const result = await pending

    expect(result.batchId).toBe('batch-fixed')
    expect(result.status).toBe('cancelled')
    expect(result.results.map((item) => item.status)).toEqual(['cancelled', 'cancelled'])
    expect(manager.cancelBatch('batch-fixed')).toBe(false)
    expect(manager.cancelBatch('missing-batch')).toBe(false)
  })

  it('keeps running when the observer throws and emits the full lifecycle', async () => {
    const events: SubagentEvent[] = []
    const manager = new SubagentManager({
      maxConcurrency: 1,
      runner: okRunner,
      onEvent: (event) => {
        events.push(event)
        throw new Error('observer failure')
      }
    })

    const result = await manager.runBatch([spec('a'), spec('b')])

    expect(result.status).toBe('completed')
    expect(result.counts.completed).toBe(2)
    expect(events.map((event) => event.type)).toEqual([
      'batch.started',
      'subagent.started',
      'subagent.settled',
      'subagent.started',
      'subagent.settled',
      'batch.completed'
    ])
  })

  it('clears timers and listeners after the batch settles', async () => {
    const events: SubagentEvent[] = []
    const manager = new SubagentManager({
      now: (() => {
        let tick = 0
        return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString()
      })(),
      runner: okRunner,
      onEvent: (event) => events.push(event)
    })

    const result = await manager.runBatch([spec('quick', { timeoutMs: 10 })])

    expect(result.results[0].status).toBe('completed')
    expect(result.startedAt).toBe('2026-01-01T00:00:00.000Z')
    expect(result.finishedAt).toBe('2026-01-01T00:00:03.000Z')
    expect(result.results[0].finishedAt).toBe('2026-01-01T00:00:02.000Z')
    expect(result.results[0].durationMs).toBe(1000)
    const eventCount = events.length
    await delay(30)
    expect(events).toHaveLength(eventCount)
    expect(events.some((event) => event.type === 'subagent.settled' && event.status !== 'completed')).toBe(false)
  })

  it('aggregates results deterministically without reporting failures as success', () => {
    const results: SubagentResult[] = [
      { id: 'a', title: 'Alpha', status: 'completed', summary: 'line one\nline two' },
      { id: 'b', title: 'Beta', status: 'failed', error: 'network down' },
      { id: 'c', title: 'Gamma', status: 'timeout' },
      { id: 'd', title: 'Delta', status: 'cancelled' },
      { id: 'e', title: 'Epsilon', status: 'rejected', error: 'not read-only' }
    ]

    const summary = aggregateSubagentResults(results)

    expect(summary).toBe(
      [
        '[completed] a (Alpha): line one line two',
        '[failed] b (Beta): network down',
        '[timeout] c (Gamma): timed out',
        '[cancelled] d (Delta): cancelled',
        '[rejected] e (Epsilon): not read-only'
      ].join('\n')
    )
    expect(aggregateSubagentResults([])).toBe('(no subagent results)')
    expect(aggregateSubagentResults(results)).toBe(summary)
  })
})
