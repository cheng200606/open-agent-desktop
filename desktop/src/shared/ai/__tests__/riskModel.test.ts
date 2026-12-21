import { describe, expect, it } from 'vitest'

import { assessToolRisk, maxRisk, requiresUserApproval } from '../permissionRiskModel'

describe('assessToolRisk (unified OpenAgent risk model)', () => {
  it('auto-approves declared read-only tools', () => {
    const assessment = assessToolRisk({ toolName: 'read_file', readOnly: true, source: 'plugin' })
    expect(assessment.level).toBe('low')
    expect(assessment.approval).toBe('auto')
    expect(requiresUserApproval(assessment)).toBe(false)
  })

  it('forbids permanently dangerous categories', () => {
    for (const category of ['os-format', 'disable-security-software', 'password-field', 'payment-transfer']) {
      const assessment = assessToolRisk({ category })
      expect(assessment.approval).toBe('forbid')
      expect(assessment.forbidden).toBe(true)
      expect(requiresUserApproval(assessment)).toBe(true)
    }
  })

  it('requires explicit approval for high-risk categories and command patterns', () => {
    expect(assessToolRisk({ category: 'file-delete' })).toMatchObject({ level: 'high', approval: 'ask' })
    expect(assessToolRisk({ category: 'git-push' }).approval).toBe('ask')
    expect(assessToolRisk({ category: 'external-publish' }).approval).toBe('ask')
    expect(assessToolRisk({ command: 'git push origin main' })).toMatchObject({ level: 'high', approval: 'ask' })
    expect(assessToolRisk({ command: 'format C:' })).toMatchObject({ level: 'critical', approval: 'ask' })
  })

  it('treats computer use, mcp and plugin operations as approval-required', () => {
    expect(assessToolRisk({ toolName: 'click', source: 'computer-use', readOnly: false }).approval).toBe('ask')
    expect(assessToolRisk({ toolName: 'click', source: 'computer-use', readOnly: true }).approval).toBe('ask')
    expect(assessToolRisk({ toolName: 'web_search', source: 'mcp', readOnly: true }).approval).toBe('auto')
    expect(assessToolRisk({ toolName: 'count_todos', source: 'plugin', readOnly: false }).approval).toBe('ask')
  })

  it('never classifies unknown non-read-only operations as low', () => {
    expect(assessToolRisk({ toolName: 'something' }).level).toBe('medium')
    expect(maxRisk('low', 'high', 'medium')).toBe('high')
    expect(maxRisk()).toBe('low')
  })
})
