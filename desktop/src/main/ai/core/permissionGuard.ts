/**
 * Main-process permission gate facade that combines the unified risk model
 * with existing approval primitives without replacing Cherry's toolApproval.
 */
import {
  assessToolRisk,
  requiresUserApproval,
  type OpenAgentApprovalMode,
  type OpenAgentRiskAssessment,
  type OpenAgentRiskInput
} from '@shared/ai/permissionRiskModel'

export interface PermissionGateResult {
  readonly assessment: OpenAgentRiskAssessment
  readonly approvalRequired: boolean
  readonly allowedWithoutApproval: boolean
  readonly blocked: boolean
}

/**
 * Evaluates one tool invocation against the unified risk model.
 * Permanently forbidden categories are blocked; everything else is either
 * auto-allowed (low risk / declared read-only) or requires user approval.
 */
export function evaluateToolPermission(
  input: OpenAgentRiskInput & { readonly userApproved?: boolean }
): PermissionGateResult {
  const assessment = assessToolRisk(input)
  const approvalRequired = requiresUserApproval(assessment)
  const blocked = assessment.approval === 'forbid'
  const allowedWithoutApproval = assessment.approval === 'auto' && !blocked
  return {
    assessment,
    approvalRequired,
    allowedWithoutApproval,
    blocked
  }
}

export function isForbiddenCategory(category: string | undefined): boolean {
  if (!category) return false
  const assessment = assessToolRisk({ category })
  return assessment.approval === 'forbid'
}

export function approvalModeFor(input: OpenAgentRiskInput): OpenAgentApprovalMode {
  return assessToolRisk(input).approval
}
