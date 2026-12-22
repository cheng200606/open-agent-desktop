/**
 * Bridges persisted Agent Task traces into episodic memory (OA-008 / OA-009).
 *
 * `recordTaskEpisode` turns a finished task into one episodic memory record
 * with provenance pointing at the task, and `recallProjectMemory` retrieves
 * project-scoped memories for a task goal. Both are pure wrappers around the
 * four-layer store; callers decide when to record (e.g. after a verified task).
 */
import type { AgentTaskEvent, AgentTaskRecord } from './agentTask'
import type { InMemoryMemoryStore, MemoryRecord } from './memory'
import { evaluateTrajectory } from './trajectoryEvaluator'

function summarizeResult(task: AgentTaskRecord): string {
  const result = task.result?.trim()
  if (!result) return ''
  return result.replace(/\s+/g, ' ').slice(0, 300)
}

/**
 * Records a finished task as an episodic memory. Never records FAILED or
 * CANCELLED tasks as successful; they are recorded with a clear outcome
 * prefix so recall cannot mistake them for verified work. Returns undefined
 * when the task is not terminal or the content is rejected by the store.
 */
export function recordTaskEpisode(
  store: InMemoryMemoryStore,
  input: {
    readonly task: AgentTaskRecord
    readonly events?: readonly AgentTaskEvent[]
    readonly scope: string
    readonly tags?: readonly string[]
  }
): MemoryRecord | undefined {
  const { task } = input
  if (task.state !== 'COMPLETED' && task.state !== 'FAILED' && task.state !== 'CANCELLED') return undefined
  const summary = evaluateTrajectory(task, input.events ?? [])
  const result = summarizeResult(task)
  const outcome =
    task.state === 'COMPLETED'
      ? `completed: ${task.goal}`
      : task.state === 'FAILED'
        ? `failed: ${task.goal}${task.lastError ? ` (${task.lastError})` : ''}`
        : `cancelled: ${task.goal}`
  const content = [
    outcome,
    result ? `result: ${result}` : '',
    `steps: ${summary.completedSteps}/${summary.expectedSteps}`
  ]
    .filter(Boolean)
    .join(' | ')
  if (!content.trim()) return undefined
  const confidence = task.state === 'COMPLETED' ? 0.85 : 0.5
  try {
    return store.put({
      layer: 'episodic',
      scope: input.scope,
      content,
      tags: [...new Set(['task', task.state.toLowerCase(), ...(input.tags ?? [])])],
      provenance: { origin: 'task', sourceId: task.id, confidence },
      importance: task.state === 'COMPLETED' ? 0.7 : 0.4
    })
  } catch {
    // Blocked or invalid content must not break task completion handling.
    return undefined
  }
}

/**
 * Recalls memories relevant to a goal within one project scope. Global
 * memories are included only when `includeGlobal` is explicitly set.
 */
export function recallProjectMemory(
  store: InMemoryMemoryStore,
  input: {
    readonly scope: string
    readonly goal: string
    readonly layers?: readonly ('working' | 'episodic' | 'semantic' | 'procedural')[]
    readonly includeGlobal?: boolean
    readonly limit?: number
  }
): MemoryRecord[] {
  const layerOrder = input.layers ?? (['procedural', 'semantic', 'episodic', 'working'] as const)
  const seen = new Set<string>()
  const records: MemoryRecord[] = []
  for (const layer of layerOrder) {
    for (const record of store.search({
      scope: input.scope,
      layer,
      text: input.goal,
      ...(input.includeGlobal ? { includeGlobal: true } : {}),
      limit: input.limit ?? 10
    })) {
      if (seen.has(record.id)) continue
      seen.add(record.id)
      records.push(record)
    }
  }
  return records.slice(0, input.limit ?? 10)
}
