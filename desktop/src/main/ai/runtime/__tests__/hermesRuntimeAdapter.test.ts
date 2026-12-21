import { describe, expect, it } from 'vitest'

import { TaskAcpBridge, type TaskAcpTransport } from '../acp/taskAcpBridge'
import { AgentRuntime, createStaticPlanner } from '../agentRuntime'
import { createHermesExecutor } from '../hermesRuntimeAdapter'

function fakeBridge() {
  const events: string[] = []
  const transport: TaskAcpTransport = {
    async startSession() {
      return {
        sessionId: 'hermes-session-1',
        async sendTurn(prompt, onEvent) {
          events.push(`turn:${prompt}`)
          onEvent({ kind: 'message', summary: 'ack' })
          return { draft: `done:${prompt}` }
        },
        async cancel() {},
        async close() {
          events.push('closed')
        }
      }
    }
  }
  return { bridge: new TaskAcpBridge({ transport }), events }
}

describe('Hermes ACP runtime adapter', () => {
  it('runs an AgentRuntime plan through TaskAcpBridge and succeeds', async () => {
    const { bridge, events } = fakeBridge()
    const runtime = new AgentRuntime({
      planner: () => ({
        id: 'p1',
        goal: 'g',
        createdAt: '2026-12-21T00:00:00.000Z',
        steps: [{ id: 's1', title: 'hermes turn', toolName: 'hermes_turn', status: 'pending' }]
      }),
      executor: createHermesExecutor({ bridge, model: 'm', cwd: '/tmp', projectId: 'p' })
    })
    const result = await runtime.run('summarize')
    expect(result.succeeded).toBe(true)
    expect(result.task.state).toBe('COMPLETED')
    expect(events).toHaveLength(2)
    expect(events[1]).toBe('closed')
    expect(events[0]).toContain('summarize')
    expect(events[0]).toContain('agent-result.md')
    // The Hermes draft is surfaced as the task result for review.
    expect(result.task.result).toContain('done:')
  })

  it('reports failure when the bridge turn fails', async () => {
    const transport: TaskAcpTransport = {
      async startSession() {
        return {
          sessionId: 's1',
          async sendTurn() {
            throw new Error('connection closed')
          },
          async cancel() {},
          async close() {}
        }
      }
    }
    const bridge = new TaskAcpBridge({ transport })
    const runtime = new AgentRuntime({
      planner: createStaticPlanner([{ title: 'hermes turn' }]),
      executor: createHermesExecutor({ bridge, model: 'm', cwd: '/tmp', projectId: 'p' }),
      maxAttempts: 2
    })
    const result = await runtime.run('fail me')
    expect(result.succeeded).toBe(false)
    expect(result.task.state).toBe('FAILED')
    expect(result.task.attempt).toBe(2)
  })
})
