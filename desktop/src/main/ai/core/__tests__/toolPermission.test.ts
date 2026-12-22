import { getEventListeners } from 'node:events'

import { afterEach, describe, expect, it } from 'vitest'

import { OpenAgentToolDispatcher } from '@shared/ai/core'
import type { OpenAgentToolDescriptor } from '@shared/ai/core'

import {
  createCorePermissionGate,
  dispatchCoreTool,
  getCoreEventBus,
  registerCoreTool,
  resetCoreBridgeForTest,
  riskInputFromToolDescriptor,
  setCoreToolApprovalHandler,
  type CorePermissionGateEvent
} from '..'

afterEach(() => {
  resetCoreBridgeForTest()
})

describe('OpenAgentToolDispatcher authorize hook', () => {
  it('rejects cancellation or registration changes while approval is pending', async () => {
    for (const cancel of [true, false]) {
      const dispatcher = new OpenAgentToolDispatcher()
      const controller = new AbortController()
      let calls = 0
      const descriptor = { name: 'demo', description: 'demo' }
      dispatcher.register(descriptor, () => calls++)
      const result = await dispatcher.dispatch(
        'demo',
        {},
        {
          signal: controller.signal,
          authorize: () => {
            if (cancel) controller.abort()
            else {
              dispatcher.unregister('demo')
              dispatcher.register(descriptor, () => calls++)
            }
            return { allow: true }
          }
        }
      )
      expect(result.ok).toBe(false)
      expect(calls).toBe(0)
    }
  })

  it('does not let an additional policy bypass the mandatory permission gate', async () => {
    registerCoreTool({ name: 'transfer', description: 'transfer', riskCategory: 'payment-transfer' }, () => 'ran')
    expect(await dispatchCoreTool('transfer', {}, { authorize: () => ({ allow: true }) })).toMatchObject({
      ok: false,
      denied: true
    })
  })
  it('prevents the handler from running when authorization is denied', async () => {
    const dispatcher = new OpenAgentToolDispatcher()
    let calls = 0
    dispatcher.register({ name: 'danger', description: 'dangerous' }, () => {
      calls += 1
      return 'ran'
    })
    const result = await dispatcher.dispatch(
      'danger',
      { a: 1 },
      { authorize: () => ({ allow: false, error: 'blocked: test policy' }) }
    )
    expect(result.ok).toBe(false)
    expect(result.denied).toBe(true)
    expect(result.error).toBe('blocked: test policy')
    expect(calls).toBe(0)
  })

  it('runs the handler after authorization and passes the descriptor to the authorizer', async () => {
    const dispatcher = new OpenAgentToolDispatcher()
    const seen: OpenAgentToolDescriptor[] = []
    dispatcher.register({ name: 'echo', description: 'echo', readOnly: true }, (input) => input)
    const result = await dispatcher.dispatch(
      'echo',
      { value: 7 },
      {
        authorize: (descriptor, input) => {
          seen.push(descriptor)
          expect(input).toEqual({ value: 7 })
          return { allow: true }
        }
      }
    )
    expect(result).toMatchObject({ ok: true, result: { value: 7 } })
    expect(seen.map((descriptor) => descriptor.name)).toEqual(['echo'])
  })

  it('treats a throwing authorizer as a denial and defaults the error message', async () => {
    const dispatcher = new OpenAgentToolDispatcher()
    let calls = 0
    dispatcher.register({ name: 'boom', description: 'boom' }, () => {
      calls += 1
    })
    const thrown = await dispatcher.dispatch('boom', undefined, {
      authorize: () => {
        throw new Error('policy engine offline')
      }
    })
    expect(thrown).toMatchObject({ ok: false, denied: true, error: 'policy engine offline' })

    const silent = await dispatcher.dispatch('boom', undefined, { authorize: () => ({ allow: false }) })
    expect(silent).toMatchObject({ ok: false, denied: true, error: 'Tool call denied: boom' })
    expect(calls).toBe(0)
  })

  it('keeps backward compatibility when no authorizer is supplied', async () => {
    const dispatcher = new OpenAgentToolDispatcher()
    dispatcher.register({ name: 'plain', description: 'plain' }, () => 42)
    expect(await dispatcher.dispatch('plain', undefined)).toMatchObject({ ok: true, result: 42 })
  })

  it('does not invoke the authorizer for unknown tools', async () => {
    const dispatcher = new OpenAgentToolDispatcher()
    let called = false
    const result = await dispatcher.dispatch('missing', undefined, {
      authorize: () => {
        called = true
        return { allow: true }
      }
    })
    expect(result).toMatchObject({ ok: false, error: 'Tool not registered: missing' })
    expect(result.denied).toBeUndefined()
    expect(called).toBe(false)
  })

  it('removes abort listeners from the caller signal after dispatch', async () => {
    const dispatcher = new OpenAgentToolDispatcher()
    dispatcher.register({ name: 'slow', description: 'slow' }, async (_input, context) => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      return context.signal.aborted ? 'aborted' : 'done'
    })
    const controller = new AbortController()
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
    const result = await dispatcher.dispatch('slow', undefined, { signal: controller.signal })
    expect(result).toMatchObject({ ok: true, result: 'done' })
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })
})

describe('riskInputFromToolDescriptor', () => {
  it('maps descriptor source prefixes and read-only flags into risk input', () => {
    expect(
      riskInputFromToolDescriptor({ name: 'sum', description: '', source: 'plugin:demo', readOnly: true })
    ).toEqual({ toolName: 'sum', source: 'plugin', readOnly: true })
    expect(riskInputFromToolDescriptor({ name: 'q', description: '', source: 'mcp:docs' })).toEqual({
      toolName: 'q',
      source: 'mcp',
      readOnly: false
    })
    expect(riskInputFromToolDescriptor({ name: 'cv', description: '', source: 'computer-use' }).source).toBe(
      'computer-use'
    )
    expect(riskInputFromToolDescriptor({ name: 'x', description: '', source: 'internal' }).source).toBe('internal')
  })

  it('reads risk categories from riskCategory or known permission names', () => {
    expect(riskInputFromToolDescriptor({ name: 'rm', description: '', riskCategory: 'File-Delete' }).category).toBe(
      'file-delete'
    )
    expect(riskInputFromToolDescriptor({ name: 'push', description: '', permission: 'git-push' }).category).toBe(
      'git-push'
    )
    expect(riskInputFromToolDescriptor({ name: 'x', description: '', permission: 'read' }).category).toBeUndefined()
  })

  it('extracts command strings from common input fields', () => {
    expect(riskInputFromToolDescriptor({ name: 'sh', description: '' }, { command: 'git push' }).command).toBe(
      'git push'
    )
    expect(riskInputFromToolDescriptor({ name: 'sh', description: '' }, { cmd: 'ls' }).command).toBe('ls')
    expect(riskInputFromToolDescriptor({ name: 'sh', description: '' }, { script: 'pwd' }).command).toBe('pwd')
    expect(riskInputFromToolDescriptor({ name: 'sh', description: '' }, 'raw string').command).toBeUndefined()
    expect(riskInputFromToolDescriptor({ name: 'sh', description: '' }, null).command).toBeUndefined()
  })
})

describe('createCorePermissionGate', () => {
  const readonlyPlugin: OpenAgentToolDescriptor = {
    name: 'sum',
    description: 'sum',
    source: 'plugin:demo',
    readOnly: true
  }
  const writeTool: OpenAgentToolDescriptor = { name: 'write_file', description: 'write', source: 'plugin:demo' }

  it('auto-allows declared read-only tools without approval', async () => {
    const events: CorePermissionGateEvent[] = []
    const gate = createCorePermissionGate({
      onApproval: () => true,
      onEvent: (event) => events.push(event)
    })
    const decision = await gate.authorize(readonlyPlugin, { a: 1 })
    expect(decision.allow).toBe(true)
    expect(decision.assessment.approval).toBe('auto')
    expect(events).toEqual([])
  })

  it('always blocks forbidden categories even when approval would be granted', async () => {
    let approvals = 0
    const gate = createCorePermissionGate({
      onApproval: () => {
        approvals += 1
        return true
      }
    })
    const decision = await gate.authorize(
      { name: 'wipe', description: 'wipe', readOnly: true, riskCategory: 'os-format' },
      undefined
    )
    expect(decision.allow).toBe(false)
    expect(decision.assessment.approval).toBe('forbid')
    expect(decision.error).toContain('blocked')
    expect(decision.error).toContain('forbidden category: os-format')
    expect(approvals).toBe(0)
  })

  it('denies approval-required tools when no approval handler is registered', async () => {
    const gate = createCorePermissionGate()
    const decision = await gate.authorize(writeTool, undefined)
    expect(decision.allow).toBe(false)
    expect(decision.error).toContain('requires user approval')
    expect(decision.error).toContain('no approval handler')
  })

  it('asks for computer-use tools even when declared read-only', async () => {
    const gate = createCorePermissionGate()
    const decision = await gate.authorize(
      { name: 'click', description: 'click', source: 'computer-use', readOnly: true },
      undefined
    )
    expect(decision.assessment.approval).toBe('ask')
    expect(decision.allow).toBe(false)
  })

  it('escalates read-only tools that require approval or declare medium/high risk', async () => {
    const gate = createCorePermissionGate()
    const required = await gate.authorize({ ...readonlyPlugin, requiresApproval: true }, undefined)
    expect(required.assessment.approval).toBe('ask')
    expect(required.allow).toBe(false)
    expect(required.error).toContain('explicit approval')

    const medium = await gate.authorize({ ...readonlyPlugin, risk: 'medium' }, undefined)
    expect(medium.assessment.approval).toBe('ask')
    expect(medium.assessment.level).toBe('medium')

    const high = await gate.authorize({ ...readonlyPlugin, risk: 'high' }, undefined)
    expect(high.assessment.approval).toBe('ask')
    expect(high.assessment.level).toBe('high')
  })

  it('escalates declared read-only tools when the input carries a dangerous command', async () => {
    const gate = createCorePermissionGate()
    const decision = await gate.authorize(
      { name: 'run', description: 'run', readOnly: true },
      { command: 'git push origin main' }
    )
    expect(decision.assessment.approval).toBe('ask')
    expect(decision.assessment.level).toBe('high')
    expect(decision.allow).toBe(false)
  })

  it('delegates ask decisions to the approval handler and reports requested/resolved events', async () => {
    const events: CorePermissionGateEvent[] = []
    const seenInputs: unknown[] = []
    const gate = createCorePermissionGate({
      generateApprovalId: () => 'ap-fixed',
      onApproval: (request) => {
        seenInputs.push(request.input)
        expect(request.approvalId).toBe('ap-fixed')
        expect(request.assessment.approval).toBe('ask')
        return true
      },
      onEvent: (event) => events.push(event)
    })
    const decision = await gate.authorize(writeTool, { path: 'a.txt' })
    expect(decision.allow).toBe(true)
    expect(seenInputs).toEqual([{ path: 'a.txt' }])
    expect(events).toEqual([
      { type: 'requested', approvalId: 'ap-fixed', toolName: 'write_file' },
      { type: 'resolved', approvalId: 'ap-fixed', toolName: 'write_file', approved: true }
    ])
  })

  it('rejects with the handler reason when approval is declined, throws, or the observer throws', async () => {
    const declined = createCorePermissionGate({ onApproval: () => ({ approved: false, reason: 'too risky' }) })
    const declinedDecision = await declined.authorize(writeTool, undefined)
    expect(declinedDecision.allow).toBe(false)
    expect(declinedDecision.error).toBe('Tool "write_file" was not approved: too risky')

    const thrown = createCorePermissionGate({
      onApproval: () => {
        throw new Error('dialog crashed')
      }
    })
    const thrownDecision = await thrown.authorize(writeTool, undefined)
    expect(thrownDecision.allow).toBe(false)
    expect(thrownDecision.error).toContain('dialog crashed')

    const noisy = createCorePermissionGate({
      onApproval: () => true,
      onEvent: () => {
        throw new Error('observer bug')
      }
    })
    expect((await noisy.authorize(writeTool, undefined)).allow).toBe(true)
  })
})

describe('Core singleton permission gate', () => {
  it('auto-allows read-only registered tools without an approval handler', async () => {
    let calls = 0
    registerCoreTool({ name: 'echo_sum', description: 'sum', readOnly: true, source: 'plugin:demo' }, (input) => {
      calls += 1
      return input
    })
    const result = await dispatchCoreTool('echo_sum', { a: 1, b: 2 })
    expect(result).toMatchObject({ ok: true, result: { a: 1, b: 2 } })
    expect(calls).toBe(1)
  })

  it('denies non-read-only tools when no approval handler is registered', async () => {
    let calls = 0
    registerCoreTool({ name: 'write_file', description: 'write', source: 'plugin:demo' }, () => {
      calls += 1
    })
    const result = await dispatchCoreTool('write_file', { path: 'x' })
    expect(result.ok).toBe(false)
    expect(result.denied).toBe(true)
    expect(result.error).toContain('requires user approval')
    expect(calls).toBe(0)
  })

  it('routes approvals through setCoreToolApprovalHandler and emits approval events', async () => {
    registerCoreTool({ name: 'write_file', description: 'write', source: 'plugin:demo' }, (input) => ({
      written: input
    }))
    const requests: string[] = []
    setCoreToolApprovalHandler((request) => {
      requests.push(request.toolName)
      return true
    })
    const approved = await dispatchCoreTool('write_file', { path: 'a.txt' })
    expect(approved).toMatchObject({ ok: true, result: { written: { path: 'a.txt' } } })
    expect(requests).toEqual(['write_file'])

    const bus = getCoreEventBus()
    const requested = bus.history({ name: 'tool.approval.requested' })
    const resolved = bus.history({ name: 'tool.approval.resolved' })
    expect(requested).toHaveLength(1)
    expect(resolved).toHaveLength(1)
    const requestedPayload = requested[0]?.payload as { approvalId?: string; toolName?: string }
    const resolvedPayload = resolved[0]?.payload as { approvalId?: string; approved?: boolean }
    expect(requestedPayload.toolName).toBe('write_file')
    expect(resolvedPayload.approvalId).toBe(requestedPayload.approvalId)
    expect(resolvedPayload.approved).toBe(true)
    expect(requested[0]?.source).toBe('permissionGate')

    setCoreToolApprovalHandler(() => ({ approved: false, reason: 'user said no' }))
    const rejected = await dispatchCoreTool('write_file', { path: 'b.txt' })
    expect(rejected).toMatchObject({ ok: false, denied: true })
    expect(rejected.error).toBe('Tool "write_file" was not approved: user said no')
    expect(bus.history({ name: 'tool.approval.resolved' })).toHaveLength(2)
    expect(bus.history({ name: 'tool.approval.resolved' })[1]?.payload).toMatchObject({ approved: false })
  })

  it('blocks forbidden categories regardless of the approval handler and resets handler state for tests', async () => {
    let calls = 0
    registerCoreTool(
      { name: 'wipe_disk', description: 'wipe', readOnly: true, riskCategory: 'disable-security-software' },
      () => {
        calls += 1
      }
    )
    registerCoreTool({ name: 'set_value', description: 'write', source: 'plugin:demo' }, () => 'ok')
    setCoreToolApprovalHandler(() => true)
    const blocked = await dispatchCoreTool('wipe_disk', undefined)
    expect(blocked).toMatchObject({ ok: false, denied: true })
    expect(blocked.error).toContain('blocked by permission policy')
    expect(blocked.error).toContain('forbidden category: disable-security-software')
    expect(calls).toBe(0)

    resetCoreBridgeForTest()
    registerCoreTool({ name: 'set_value', description: 'write', source: 'plugin:demo' }, () => 'ok')
    const afterReset = await dispatchCoreTool('set_value', undefined)
    expect(afterReset.ok).toBe(false)
    expect(afterReset.denied).toBe(true)
  })
})
