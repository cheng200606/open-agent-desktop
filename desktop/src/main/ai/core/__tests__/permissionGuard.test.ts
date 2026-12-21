import { describe, expect, it } from 'vitest'

import { approvalModeFor, evaluateToolPermission, isForbiddenCategory } from '../permissionGuard'

describe('evaluateToolPermission', () => {
  it('blocks permanently forbidden categories regardless of approval', () => {
    const result = evaluateToolPermission({ category: 'os-format', userApproved: true })
    expect(result.blocked).toBe(true)
    expect(result.allowedWithoutApproval).toBe(false)
    expect(result.assessment.forbidden).toBe(true)
  })

  it('auto-allows low-risk read-only tools and requires approval otherwise', () => {
    const readonly = evaluateToolPermission({ toolName: 'read_file', readOnly: true, source: 'plugin' })
    expect(readonly.allowedWithoutApproval).toBe(true)
    expect(readonly.approvalRequired).toBe(false)

    const high = evaluateToolPermission({ category: 'git-push' })
    expect(high.allowedWithoutApproval).toBe(false)
    expect(high.approvalRequired).toBe(true)
    expect(high.blocked).toBe(false)
    expect(approvalModeFor({ category: 'git-push' })).toBe('ask')
  })

  it('recognizes forbidden categories', () => {
    expect(isForbiddenCategory('payment-transfer')).toBe(true)
    expect(isForbiddenCategory('file-delete')).toBe(false)
    expect(isForbiddenCategory(undefined)).toBe(false)
  })
})
