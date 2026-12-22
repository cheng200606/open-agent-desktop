/**
 * Main-process permission gate facade that combines the unified risk model
 * with existing approval primitives without replacing Cherry's toolApproval.
 */
import type { OpenAgentToolDescriptor } from '@shared/ai/core'
import {
  FORBIDDEN_CATEGORIES,
  HIGH_RISK_CATEGORIES,
  assessToolRisk,
  maxRisk,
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

const KNOWN_RISK_CATEGORIES: ReadonlySet<string> = new Set<string>([...FORBIDDEN_CATEGORIES, ...HIGH_RISK_CATEGORIES])

function normalizeSource(source: string | undefined): string | undefined {
  if (typeof source !== 'string') return undefined
  const value = source.trim().toLowerCase()
  if (!value) return undefined
  if (
    value === 'computer-use' ||
    value === 'computer_use' ||
    value.startsWith('computer-use:') ||
    value.startsWith('computer_use:')
  ) {
    return 'computer-use'
  }
  if (value === 'mcp' || value.startsWith('mcp:') || value.startsWith('mcp-')) return 'mcp'
  if (value === 'plugin' || value.startsWith('plugin:')) return 'plugin'
  return value
}

function categoryFromDescriptor(descriptor: OpenAgentToolDescriptor): string | undefined {
  if (typeof descriptor.riskCategory === 'string' && descriptor.riskCategory.trim().length > 0) {
    return descriptor.riskCategory.trim().toLowerCase()
  }
  const permission = typeof descriptor.permission === 'string' ? descriptor.permission.trim().toLowerCase() : ''
  if (permission && KNOWN_RISK_CATEGORIES.has(permission)) return permission
  return undefined
}

function commandFromInput(input: unknown): string | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const record = input as Readonly<Record<string, unknown>>
  for (const key of ['command', 'cmd', 'script'] as const) {
    const value = record[key]
    if (typeof value === 'string' && value.trim().length > 0) return value
  }
  return undefined
}

/**
 * Builds a risk-model input from a registered tool descriptor and its invocation
 * input. Tool handlers cannot loosen the assessment: the source, read-only flag,
 * declared risk category and any command string are always taken into account.
 */
export function riskInputFromToolDescriptor(descriptor: OpenAgentToolDescriptor, input?: unknown): OpenAgentRiskInput {
  const category = categoryFromDescriptor(descriptor)
  const command = commandFromInput(input)
  return {
    toolName: descriptor.name,
    source: normalizeSource(descriptor.source),
    readOnly: descriptor.readOnly === true,
    ...(category ? { category } : {}),
    ...(command ? { command } : {})
  }
}

export interface CorePermissionApprovalRequest {
  readonly approvalId: string
  readonly toolName: string
  readonly input: unknown
  readonly descriptor: OpenAgentToolDescriptor
  readonly assessment: OpenAgentRiskAssessment
}

export type CorePermissionApprovalDecision = boolean | { readonly approved: boolean; readonly reason?: string }

export type CorePermissionApprovalHandler = (
  request: CorePermissionApprovalRequest
) => CorePermissionApprovalDecision | Promise<CorePermissionApprovalDecision>

export type CorePermissionGateEvent =
  | { readonly type: 'requested'; readonly approvalId: string; readonly toolName: string }
  | {
      readonly type: 'resolved'
      readonly approvalId: string
      readonly toolName: string
      readonly approved: boolean
      readonly reason?: string
    }

export interface CorePermissionGateDecision {
  readonly allow: boolean
  readonly error?: string
  readonly assessment: OpenAgentRiskAssessment
}

export interface CorePermissionGateOptions {
  readonly onApproval?: CorePermissionApprovalHandler
  readonly onEvent?: (event: CorePermissionGateEvent) => void
  readonly generateApprovalId?: () => string
}

export interface CorePermissionGate {
  authorize(descriptor: OpenAgentToolDescriptor, input: unknown): Promise<CorePermissionGateDecision>
}

function safeEmit(
  listener: ((event: CorePermissionGateEvent) => void) | undefined,
  event: CorePermissionGateEvent
): void {
  try {
    listener?.(event)
  } catch {
    // Observers must never change the permission decision.
  }
}

/**
 * Wraps the unified risk model into a gate that the Core tool dispatcher runs
 * before every handler invocation:
 * - `forbid` is always denied (no approval can override it);
 * - `auto` is allowed, unless the descriptor explicitly requires approval or
 *   declares medium/high risk;
 * - `ask` is delegated to `onApproval`; without a handler the call is denied
 *   with an explanation instead of silently running.
 */
export function createCorePermissionGate(options: CorePermissionGateOptions = {}): CorePermissionGate {
  const generateApprovalId = options.generateApprovalId ?? (() => `approval-${crypto.randomUUID()}`)
  return {
    async authorize(descriptor, input) {
      const riskInput = riskInputFromToolDescriptor(descriptor, input)
      const base = assessToolRisk(riskInput)
      let approval = base.approval
      let level = base.level
      const reasons = [...base.reasons]
      if (approval === 'auto') {
        if (descriptor.requiresApproval === true) {
          approval = 'ask'
          level = maxRisk(level, 'medium')
          reasons.push('tool requires explicit approval')
        } else if (descriptor.risk === 'high' || descriptor.risk === 'medium') {
          approval = 'ask'
          level = maxRisk(level, descriptor.risk)
          reasons.push(`descriptor declares ${descriptor.risk} risk`)
        }
      }
      const assessment: OpenAgentRiskAssessment = { ...base, level, approval, reasons }

      if (approval === 'auto') return { allow: true, assessment }

      const detail = reasons.length > 0 ? reasons.join('; ') : 'no risk metadata'
      if (approval === 'forbid') {
        return { allow: false, error: `Tool "${descriptor.name}" blocked by permission policy: ${detail}`, assessment }
      }

      if (!options.onApproval) {
        return {
          allow: false,
          error: `Tool "${descriptor.name}" requires user approval (${detail}), but no approval handler is registered`,
          assessment
        }
      }

      const approvalId = generateApprovalId()
      safeEmit(options.onEvent, { type: 'requested', approvalId, toolName: descriptor.name })
      let approved = false
      let reason: string | undefined
      try {
        const decision = await options.onApproval({
          approvalId,
          toolName: descriptor.name,
          input,
          descriptor,
          assessment
        })
        if (typeof decision === 'boolean') approved = decision
        else {
          approved = decision.approved === true
          reason = typeof decision.reason === 'string' ? decision.reason : undefined
        }
      } catch (error: unknown) {
        approved = false
        reason = error instanceof Error ? error.message : String(error)
      }
      safeEmit(options.onEvent, {
        type: 'resolved',
        approvalId,
        toolName: descriptor.name,
        approved,
        ...(reason ? { reason } : {})
      })
      if (approved) return { allow: true, assessment }
      return {
        allow: false,
        error: `Tool "${descriptor.name}" was not approved${reason ? `: ${reason}` : ''}`,
        assessment
      }
    }
  }
}
