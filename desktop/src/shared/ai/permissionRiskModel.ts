/**
 * OpenAgent unified risk & permission model (Phase 1).
 *
 * Distinct from Cherry's existing `permissionRisk.ts` (which computes UI
 * permission effects for shell tools). This model classifies tools and
 * operations from all sources into one risk level and approval policy that
 * the Core, MCP/Computer Use bridges and future Agent Runtime can share.
 */
export type OpenAgentRiskLevel = 'low' | 'medium' | 'high' | 'critical'

export type OpenAgentApprovalMode = 'auto' | 'ask' | 'forbid'

export interface OpenAgentRiskAssessment {
  readonly level: OpenAgentRiskLevel
  readonly approval: OpenAgentApprovalMode
  readonly reasons: readonly string[]
  readonly forbidden?: boolean
}

export interface OpenAgentRiskInput {
  readonly toolName?: string
  readonly source?: string
  readonly readOnly?: boolean
  readonly operation?: string
  readonly category?: string
  readonly command?: string
  readonly args?: Readonly<Record<string, unknown>>
}

export const HIGH_RISK_CATEGORIES = [
  'file-delete',
  'external-publish',
  'payment',
  'git-push',
  'batch-edit'
] as const

export const FORBIDDEN_CATEGORIES = [
  'os-format',
  'disable-security-software',
  'password-field',
  'payment-transfer'
] as const

const CRITICAL_PATTERNS: readonly RegExp[] = [
  /\b(format|mkfs|diskpart|wipefs)\b/i,
  /\bRemove-Item\b.*\b-Recurse\b/i,
  /(?:^|[\s;&|])rm\s+-rf\s+(?:\/|[A-Za-z]:[\\/])/i,
  /\bshutdown\b|\breboot\b/i
]

const HIGH_PATTERNS: readonly RegExp[] = [
  /\bgit\s+push\b/i,
  /\b(npm|pnpm|yarn)\s+publish\b/i,
  /\b(cmd|bash|sh|powershell)\b.*\b(del|rmdir|Remove-Item)\b/i,
  /\bcurl\b.*\b-X\s*(POST|PUT|PATCH|DELETE)\b/i,
  /\bpayment\b|\btransfer\b|\bcheckout\b/i
]

const MEDIUM_PATTERNS: readonly RegExp[] = [
  /\bgit\s+(commit|merge|rebase|reset)\b/i,
  /\b(chmod|chown|icacls)\b/i,
  /\bmv\b|\bmove\b|\brename\b/i
]

function containsAny(patterns: readonly RegExp[], text: string): boolean {
  return patterns.some((pattern) => pattern.test(text))
}

export function assessToolRisk(input: OpenAgentRiskInput): OpenAgentRiskAssessment {
  const reasons: string[] = []
  const haystack = [input.command, input.operation, input.category, input.toolName]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join(' ')

  const category = input.category?.trim().toLowerCase()
  if (category && (FORBIDDEN_CATEGORIES as readonly string[]).includes(category)) {
    return { level: 'critical', approval: 'forbid', reasons: [`forbidden category: ${category}`], forbidden: true }
  }
  if (category && (HIGH_RISK_CATEGORIES as readonly string[]).includes(category)) {
    return { level: 'high', approval: 'ask', reasons: [`high-risk category: ${category}`] }
  }

  if (containsAny(CRITICAL_PATTERNS, haystack)) {
    return { level: 'critical', approval: 'ask', reasons: ['destructive or system-level command pattern'] }
  }
  if (containsAny(HIGH_PATTERNS, haystack)) {
    return { level: 'high', approval: 'ask', reasons: ['external/irreversible command pattern'] }
  }
  if (containsAny(MEDIUM_PATTERNS, haystack)) {
    return { level: 'medium', approval: 'ask', reasons: ['state-changing command pattern'] }
  }

  if (input.readOnly === true) {
    reasons.push('declared read-only')
    if (input.source === 'computer-use') {
      reasons.push('computer use always requires approval on first use')
      return { level: 'medium', approval: 'ask', reasons }
    }
    return { level: 'low', approval: 'auto', reasons }
  }

  if (input.source === 'computer-use') {
    return { level: 'high', approval: 'ask', reasons: ['computer use can change desktop state'] }
  }
  if (input.source === 'mcp') {
    return { level: 'medium', approval: 'ask', reasons: ['external MCP tool'] }
  }
  if (input.source === 'plugin') {
    return { level: 'medium', approval: 'ask', reasons: ['third-party plugin (no sandbox)'] }
  }
  return { level: 'medium', approval: 'ask', reasons: ['unclassified non-read-only operation'] }
}

export const RISK_ORDER: Readonly<Record<OpenAgentRiskLevel, number>> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3
}

export function maxRisk(...levels: readonly OpenAgentRiskLevel[]): OpenAgentRiskLevel {
  return levels.reduce<OpenAgentRiskLevel>(
    (current, level) => (RISK_ORDER[level] > RISK_ORDER[current] ? level : current),
    'low'
  )
}

export function requiresUserApproval(assessment: OpenAgentRiskAssessment): boolean {
  return assessment.approval === 'ask' || assessment.approval === 'forbid'
}
