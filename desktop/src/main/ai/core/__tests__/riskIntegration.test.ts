import { describe, expect, it } from 'vitest'

import { assessToolRisk, maxRisk } from '@shared/ai/permissionRiskModel'

import { getCoreCapabilities, registerCoreCapability } from '..'

describe('Core capability risk metadata', () => {
  it('exposes unified risk assessments for registered capabilities', () => {
    registerCoreCapability({
      id: 'tool:computer_use:click',
      kind: 'tool',
      name: 'computer_use:click',
      source: 'computer-use',
      enabled: true
    })
    const descriptor = getCoreCapabilities().get('tool:computer_use:click')
    const assessment = assessToolRisk({ toolName: descriptor?.name, source: 'computer-use', readOnly: false })
    expect(assessment.approval).toBe('ask')
    expect(maxRisk(assessment.level, 'low')).toBe('high')
  })
})
