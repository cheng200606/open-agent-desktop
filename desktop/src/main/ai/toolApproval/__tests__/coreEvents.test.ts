import { afterEach, describe, expect, it } from 'vitest'

import { getCoreEventBus, resetCoreBridgeForTest } from '@main/ai/core'

import { toolApprovalRegistry } from '../ToolApprovalRegistry'

afterEach(() => {
  toolApprovalRegistry.clear('test-reset')
  resetCoreBridgeForTest()
})

describe('ToolApprovalRegistry core events', () => {
  it('emits requested and resolved events with approval metadata', async () => {
    const result = new Promise<{ approved: boolean }>((resolve) => {
      toolApprovalRegistry.register({
        approvalId: 'ap-core-1',
        sessionId: 's-core',
        toolCallId: 'call-core',
        toolName: 'bash',
        originalInput: { cmd: 'ls' },
        resolve
      })
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    const requested = getCoreEventBus().history({ name: 'tool.approval.requested' })[0] as
      | { payload: { approvalId?: string; toolName?: string; sessionId?: string } }
      | undefined
    expect(requested?.payload).toMatchObject({ approvalId: 'ap-core-1', toolName: 'bash', sessionId: 's-core' })

    toolApprovalRegistry.dispatch('ap-core-1', { approved: false, reason: 'denied' })
    await result
    await new Promise((resolve) => setTimeout(resolve, 5))
    const resolved = getCoreEventBus().history({ name: 'tool.approval.resolved' })[0] as
      | { payload: { approved?: boolean; reason?: string } }
      | undefined
    expect(resolved?.payload).toMatchObject({ approved: false, reason: 'denied' })
  })
})
