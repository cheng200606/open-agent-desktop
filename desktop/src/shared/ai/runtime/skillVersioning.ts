/**
 * Phase 2 Skill Versioning (OA-014).
 *
 * Unified skill registry, versioning, provenance, permission metadata and
 * rollback for OpenAgent-managed skills. This complements (not replaces) the
 * existing Cherry `SkillService` (installed skills on disk) and Hermes
 * `SKILL.md` skills: the shared contract here parses `SKILL.md` frontmatter,
 * tracks every version with origin/author/experiment provenance, enforces
 * declarative permissions through the unified risk model, and ties promotion
 * / rollback to an `ExperimentTracker` experiment.
 *
 * Pure and Electron-free so it can run in tests, the main process and the
 * renderer. Skill content is procedural memory; records can be mirrored into
 * the OA-008 procedural layer via `proceduralMemoryForSkill`.
 */
import { assessToolRisk, type OpenAgentRiskAssessment } from '../permissionRiskModel'
import type { ExperimentRecord, ExperimentTracker } from './experimentTracker'

export const SKILL_VERSIONING_VERSION = 1

export type SkillSourceKind = 'authored' | 'extracted' | 'imported' | 'hermes' | 'builtin'

export interface SkillProvenance {
  readonly source: SkillSourceKind
  /** Task/conversation/experiment this skill came from, when applicable. */
  readonly sourceId?: string
  readonly author: string
  readonly createdAt: string
}

export interface SkillPermission {
  /** Tools/commands the skill may use; declared, not automatically granted. */
  readonly tools: readonly string[]
  /** `read-only` skills must declare `readOnly: true` on every tool. */
  readonly readOnly: boolean
  /** Risk category used by `assessToolRisk` (e.g. `file-write`, `git-push`). */
  readonly riskCategory?: string
  /** Optional allow-list of workspace scopes; empty means "caller decides". */
  readonly allowedScopes?: readonly string[]
}

export interface SkillDependency {
  readonly name: string
  readonly version?: string
}

export interface SkillMetadata {
  readonly name: string
  readonly description: string
  readonly version?: string
  readonly tags?: readonly string[]
  readonly dependencies?: readonly SkillDependency[]
  readonly prerequisites?: readonly string[]
}

export interface SkillVersionRecord {
  readonly version: number
  readonly content: string
  readonly metadata: SkillMetadata
  readonly permissions: SkillPermission
  readonly provenance: SkillProvenance
  readonly at: string
  readonly notes?: string
  readonly experimentId?: string
}

export type SkillStatus = 'active' | 'disabled' | 'archived'

export interface SkillRecord {
  readonly id: string
  readonly name: string
  readonly status: SkillStatus
  readonly currentVersion: number
  readonly versions: readonly SkillVersionRecord[]
  readonly createdAt: string
  readonly updatedAt: string
  readonly experimentId?: string
}

export interface SkillCreateInput {
  readonly id?: string
  readonly name: string
  readonly description: string
  readonly content: string
  readonly version?: string
  readonly tags?: readonly string[]
  readonly dependencies?: readonly SkillDependency[]
  readonly prerequisites?: readonly string[]
  readonly permissions?: Partial<SkillPermission>
  readonly provenance: Omit<SkillProvenance, 'createdAt'> & { readonly createdAt?: string }
  readonly notes?: string
  readonly experimentId?: string
}

export interface SkillUpdateInput {
  readonly description?: string
  readonly content?: string
  readonly version?: string
  readonly tags?: readonly string[]
  readonly dependencies?: readonly SkillDependency[]
  readonly prerequisites?: readonly string[]
  readonly permissions?: Partial<SkillPermission>
  readonly provenance: Omit<SkillProvenance, 'createdAt'> & { readonly createdAt?: string }
  readonly notes?: string
  readonly experimentId?: string
}

export type SkillErrorCode = 'not_found' | 'invalid' | 'blocked' | 'permission' | 'version_conflict' | 'experiment_gate'

export class SkillError extends Error {
  readonly code: SkillErrorCode

  constructor(code: SkillErrorCode, message: string) {
    super(message)
    this.name = 'SkillError'
    this.code = code
  }
}

export const SKILL_MAX_CONTENT_CHARS = 50_000
export const SKILL_MAX_VERSIONS = 50
export const SKILL_MAX_NAME_CHARS = 80

/**
 * Permissions that may never be granted to a self-authored skill without an
 * explicit higher-level (L2) approval, and dangerous categories that are
 * forbidden entirely. Mirrors the unified risk model.
 */
const FORBIDDEN_PERMISSION_CATEGORIES = new Set([
  'os-format',
  'disable-security-software',
  'password-field',
  'payment-transfer'
])

const BLOCKED_SKILL_CONTENT = [
  /\b(?:password|passwd|secret|api[-_ ]?key|token|密码|密钥|口令)\s*[:=：]/i,
  /bearer\s+\S+/i,
  /-----BEGIN .*PRIVATE KEY-----/,
  /(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{8,}/,
  /https?:\/\/[^/\s]+:[^/\s]+@/
]

export function containsBlockedSkillContent(text: string): boolean {
  return BLOCKED_SKILL_CONTENT.some((pattern) => pattern.test(text))
}

export interface ParsedSkillMarkdown {
  readonly metadata: SkillMetadata
  readonly content: string
  readonly raw: string
}

/**
 * Parses a Hermes-compatible `SKILL.md` document: YAML-like frontmatter
 * between leading `---` markers (`name`, `description`, `version`, `tags`,
 * `dependencies`, `prerequisites`) followed by the Markdown body. Parsing is
 * deliberately conservative (no YAML dependency) and returns the body if no
 * frontmatter is present.
 */
export function parseSkillMarkdown(raw: string): ParsedSkillMarkdown {
  const text = raw.replace(/\r\n/g, '\n')
  const nameFallback = 'unnamed-skill'
  if (!text.startsWith('---\n')) {
    const firstLine =
      text
        .split('\n')
        .find((line) => line.trim().length > 0)
        ?.trim() ?? ''
    return {
      metadata: { name: nameFallback, description: firstLine.slice(0, 200) },
      content: text.trim(),
      raw
    }
  }
  const end = text.indexOf('\n---', 4)
  if (end < 0) throw new SkillError('invalid', 'Unterminated skill frontmatter')
  const header = text.slice(4, end)
  const body = text.slice(end + 4).replace(/^\n+/, '')
  const fields = new Map<string, string>()
  const lists = new Map<string, string[]>()
  let currentList: string | undefined
  for (const line of header.split('\n')) {
    if (!line.trim()) continue
    const listItem = /^\s*-\s+(.*)$/.exec(line)
    if (listItem && currentList) {
      const list = lists.get(currentList) ?? []
      list.push(listItem[1].trim())
      lists.set(currentList, list)
      continue
    }
    currentList = undefined
    const separator = line.indexOf(':')
    if (separator < 0) continue
    const key = line.slice(0, separator).trim()
    const value = line.slice(separator + 1).trim()
    if (value === '') currentList = key
    else fields.set(key, value.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1'))
  }
  const tags = (
    lists.get('tags') ??
    fields
      .get('tags')
      ?.split(',')
      .map((tag) => tag.trim()) ??
    []
  ).filter(Boolean)
  const dependencies = (lists.get('dependencies') ?? []).map((entry) => {
    const [name, version] = entry.split('@')
    return { name: name.trim(), ...(version ? { version: version.trim() } : {}) }
  })
  const prerequisites = lists.get('prerequisites') ?? []
  return {
    metadata: {
      name: fields.get('name')?.trim() || nameFallback,
      description: fields.get('description')?.trim() || '',
      ...(fields.get('version') ? { version: fields.get('version')!.trim() } : {}),
      ...(tags.length ? { tags } : {}),
      ...(dependencies.length ? { dependencies } : {}),
      ...(prerequisites.length ? { prerequisites } : {})
    },
    content: body.trim(),
    raw
  }
}

/** Computes the effective permission assessment for a skill. */
export function assessSkillPermission(permission: SkillPermission): OpenAgentRiskAssessment {
  const readOnlyInputs = permission.tools.map((tool) => {
    const assessment = assessToolRisk({
      toolName: tool,
      source: 'skill',
      readOnly: permission.readOnly,
      ...(permission.riskCategory ? { category: permission.riskCategory } : {})
    })
    return assessment
  })
  const categoryAssessment = permission.riskCategory
    ? assessToolRisk({
        category: permission.riskCategory,
        toolName: permission.tools[0],
        source: 'skill',
        readOnly: permission.readOnly
      })
    : undefined
  const evaluations = [categoryAssessment, ...readOnlyInputs].filter(
    (entry): entry is OpenAgentRiskAssessment => entry !== undefined
  )
  if (evaluations.length === 0) return assessToolRisk({ source: 'skill', readOnly: permission.readOnly })
  const highest = evaluations.reduce((worst, candidate) => {
    const rank = (level: OpenAgentRiskAssessment['level']) =>
      level === 'critical' ? 4 : level === 'high' ? 3 : level === 'medium' ? 2 : 1
    if (rank(candidate.level) > rank(worst.level)) return candidate
    if (candidate.approval === 'forbid' && worst.approval !== 'forbid') return candidate
    if (candidate.approval === 'ask' && worst.approval === 'auto') return candidate
    return worst
  })
  return highest
}

function normalizePermission(input: Partial<SkillPermission> | undefined): SkillPermission {
  const tools = [...new Set((input?.tools ?? []).map((tool) => tool.trim()).filter(Boolean))]
  return {
    tools,
    readOnly: input?.readOnly === true,
    ...(input?.riskCategory ? { riskCategory: input.riskCategory.trim() } : {}),
    ...(input?.allowedScopes
      ? { allowedScopes: [...new Set(input.allowedScopes.map((scope) => scope.trim()).filter(Boolean))] }
      : {})
  }
}

function validateSkillContent(content: string): string {
  const trimmed = content.trim()
  if (!trimmed) throw new SkillError('invalid', 'Skill content is required')
  if (trimmed.length > SKILL_MAX_CONTENT_CHARS) {
    throw new SkillError('invalid', `Skill content exceeds ${SKILL_MAX_CONTENT_CHARS} characters`)
  }
  if (containsBlockedSkillContent(trimmed)) {
    throw new SkillError('blocked', 'Skill content looks like it contains a credential')
  }
  return trimmed
}

function cloneSkillRecord(record: SkillRecord): SkillRecord {
  return {
    ...record,
    versions: record.versions.map((version) => ({
      ...version,
      metadata: {
        ...version.metadata,
        ...(version.metadata.tags ? { tags: [...version.metadata.tags] } : {}),
        ...(version.metadata.dependencies
          ? { dependencies: version.metadata.dependencies.map((dependency) => ({ ...dependency })) }
          : {}),
        ...(version.metadata.prerequisites ? { prerequisites: [...version.metadata.prerequisites] } : {})
      },
      permissions: {
        ...version.permissions,
        tools: [...version.permissions.tools],
        ...(version.permissions.allowedScopes ? { allowedScopes: [...version.permissions.allowedScopes] } : {})
      },
      provenance: { ...version.provenance }
    }))
  }
}

function validateName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) throw new SkillError('invalid', 'Skill name is required')
  if (trimmed.length > SKILL_MAX_NAME_CHARS) throw new SkillError('invalid', 'Skill name is too long')
  if ([...trimmed].some((char) => char.charCodeAt(0) < 0x20)) {
    throw new SkillError('invalid', 'Skill name contains control characters')
  }
  return trimmed
}

function validateMetadata(input: SkillCreateInput | SkillUpdateInput, existing?: SkillMetadata): SkillMetadata {
  const description = (input.description ?? existing?.description ?? '').trim()
  if (!description) throw new SkillError('invalid', 'Skill description is required')
  const tags = [...new Set((input.tags ?? existing?.tags ?? []).map((tag) => tag.trim()).filter(Boolean))]
  const dependencies = (input.dependencies ?? existing?.dependencies ?? []).map((dependency) => ({
    name: dependency.name.trim(),
    ...(dependency.version ? { version: dependency.version.trim() } : {})
  }))
  if (dependencies.some((dependency) => !dependency.name)) {
    throw new SkillError('invalid', 'Skill dependency requires a name')
  }
  const prerequisites = [
    ...new Set((input.prerequisites ?? existing?.prerequisites ?? []).map((p) => p.trim()).filter(Boolean))
  ]
  return {
    name: existing?.name ?? '',
    description,
    ...((input.version ?? existing?.version) ? { version: input.version ?? existing?.version ?? '' } : {}),
    ...(tags.length ? { tags } : {}),
    ...(dependencies.length ? { dependencies } : {}),
    ...(prerequisites.length ? { prerequisites } : {})
  }
}

export interface SkillRegistryOptions {
  readonly now?: () => string
  readonly generateId?: () => string
  readonly maxVersionsPerSkill?: number
}

interface StoredSkill {
  record: SkillRecord
}

/**
 * In-memory skill registry with immutable version history. Version history is
 * append-only; rollback appends a new version that restores earlier content
 * (never rewrites history), matching OA-013 experiment rollback semantics.
 */
export class SkillRegistry {
  private readonly skills = new Map<string, StoredSkill>()
  private readonly now: () => string
  private readonly generateId: () => string
  private readonly maxVersions: number

  constructor(options: SkillRegistryOptions = {}) {
    this.now = options.now ?? (() => new Date().toISOString())
    this.generateId = options.generateId ?? (() => `skill-${Math.random().toString(36).slice(2, 10)}`)
    this.maxVersions = options.maxVersionsPerSkill ?? SKILL_MAX_VERSIONS
  }

  private require(id: string): StoredSkill {
    const stored = this.skills.get(id)
    if (!stored) throw new SkillError('not_found', `Skill not found: ${id}`)
    return stored
  }

  /** Rejects permissions that can never be granted without higher-level approval. */
  private assertPermissions(permission: SkillPermission): void {
    if (permission.riskCategory && FORBIDDEN_PERMISSION_CATEGORIES.has(permission.riskCategory)) {
      throw new SkillError('permission', `Skill permission category is forbidden: ${permission.riskCategory}`)
    }
    const assessment = assessSkillPermission(permission)
    if (assessment.approval === 'forbid') {
      throw new SkillError(
        'permission',
        `Skill permission is forbidden: ${assessment.reasons.join('; ') || 'risk policy'}`
      )
    }
  }

  create(input: SkillCreateInput): SkillRecord {
    const name = validateName(input.name)
    const content = validateSkillContent(input.content)
    const metadata: SkillMetadata = {
      ...validateMetadata(input),
      name
    }
    const permissions = normalizePermission(input.permissions)
    this.assertPermissions(permissions)
    const id = input.id ?? this.generateId()
    if (this.skills.has(id)) throw new SkillError('invalid', `Skill already exists: ${id}`)
    const at = this.now()
    const provenance: SkillProvenance = {
      source: input.provenance.source,
      ...(input.provenance.sourceId ? { sourceId: input.provenance.sourceId } : {}),
      author: input.provenance.author.trim() || 'unknown',
      createdAt: input.provenance.createdAt ?? at
    }
    const version: SkillVersionRecord = {
      version: 1,
      content,
      metadata,
      permissions,
      provenance,
      at,
      ...(input.notes ? { notes: input.notes } : {}),
      ...(input.experimentId ? { experimentId: input.experimentId } : {})
    }
    const record: SkillRecord = {
      id,
      name,
      status: 'active',
      currentVersion: 1,
      versions: [version],
      createdAt: at,
      updatedAt: at,
      ...(input.experimentId ? { experimentId: input.experimentId } : {})
    }
    this.skills.set(id, { record })
    return record
  }

  /**
   * Registers a skill from a Hermes `SKILL.md` document. Permissions default
   * to read-only (no tools) unless explicitly supplied.
   */
  importFromMarkdown(
    raw: string,
    options: {
      readonly id?: string
      readonly source?: SkillSourceKind
      readonly author?: string
      readonly permissions?: Partial<SkillPermission>
      readonly tags?: readonly string[]
    } = {}
  ): SkillRecord {
    const parsed = parseSkillMarkdown(raw)
    return this.create({
      ...(options.id ? { id: options.id } : {}),
      name: parsed.metadata.name,
      description: parsed.metadata.description || parsed.metadata.name,
      content: parsed.content,
      ...(parsed.metadata.version ? { version: parsed.metadata.version } : {}),
      ...((options.tags ?? parsed.metadata.tags) ? { tags: options.tags ?? parsed.metadata.tags } : {}),
      ...(parsed.metadata.dependencies ? { dependencies: parsed.metadata.dependencies } : {}),
      ...(parsed.metadata.prerequisites ? { prerequisites: parsed.metadata.prerequisites } : {}),
      permissions: options.permissions ?? { readOnly: true },
      provenance: { source: options.source ?? 'hermes', author: options.author ?? 'unknown' }
    })
  }

  get(id: string): SkillRecord | undefined {
    const stored = this.skills.get(id)
    return stored ? cloneSkillRecord(stored.record) : undefined
  }

  list(query: { readonly status?: SkillStatus; readonly tag?: string; readonly text?: string } = {}): SkillRecord[] {
    const text = query.text?.trim().toLowerCase()
    const results: SkillRecord[] = []
    for (const stored of this.skills.values()) {
      const record = stored.record
      if (query.status && record.status !== query.status) continue
      const current = record.versions[record.versions.length - 1]
      if (query.tag && !(current?.metadata.tags ?? []).includes(query.tag)) continue
      if (text) {
        const haystack =
          `${record.name} ${current?.metadata.description ?? ''} ${(current?.metadata.tags ?? []).join(' ')}`.toLowerCase()
        if (!haystack.includes(text)) continue
      }
      results.push(cloneSkillRecord(record))
    }
    return results.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
  }

  /** Appends a new version. Requires provenance; returns the updated record. */
  update(id: string, input: SkillUpdateInput): SkillRecord {
    const stored = this.require(id)
    const record = stored.record
    if (record.versions.length >= this.maxVersions) {
      throw new SkillError('version_conflict', `Skill ${id} reached its ${this.maxVersions}-version limit`)
    }
    const current = record.versions[record.versions.length - 1]
    const content = input.content === undefined ? current.content : validateSkillContent(input.content)
    const metadata = validateMetadata(input, current.metadata)
    const permissions = input.permissions
      ? normalizePermission({ ...current.permissions, ...input.permissions })
      : normalizePermission(current.permissions)
    this.assertPermissions(permissions)
    const at = this.now()
    const nextVersion: SkillVersionRecord = {
      version: record.currentVersion + 1,
      content,
      metadata,
      permissions,
      provenance: {
        source: input.provenance.source,
        ...(input.provenance.sourceId ? { sourceId: input.provenance.sourceId } : {}),
        author: input.provenance.author.trim() || 'unknown',
        createdAt: input.provenance.createdAt ?? at
      },
      at,
      ...(input.notes ? { notes: input.notes } : {}),
      ...(input.experimentId ? { experimentId: input.experimentId } : {})
    }
    const updated: SkillRecord = {
      ...record,
      currentVersion: nextVersion.version,
      versions: [...record.versions, nextVersion],
      updatedAt: at,
      ...(input.experimentId ? { experimentId: input.experimentId } : {})
    }
    stored.record = updated
    return cloneSkillRecord(updated)
  }

  /** Returns a previous version as immutable data (no state change). */
  getVersion(id: string, version: number): SkillVersionRecord | undefined {
    const record = this.require(id).record
    return record.versions.find((entry) => entry.version === version)
  }

  /**
   * Rolls back to an earlier version by appending a new version with that
   * version's content/metadata/permissions (history is preserved for audit).
   */
  rollback(
    id: string,
    version: number,
    provenance: Omit<SkillProvenance, 'createdAt'> & { readonly createdAt?: string },
    notes?: string
  ): SkillRecord {
    const record = this.require(id).record
    const target = record.versions.find((entry) => entry.version === version)
    if (!target) throw new SkillError('not_found', `Skill version not found: ${id}@${version}`)
    if (record.versions.length >= this.maxVersions) {
      throw new SkillError('version_conflict', `Skill ${id} reached its ${this.maxVersions}-version limit`)
    }
    const at = this.now()
    const nextVersion: SkillVersionRecord = {
      version: record.currentVersion + 1,
      content: target.content,
      metadata: target.metadata,
      permissions: target.permissions,
      provenance: {
        source: 'authored',
        ...(provenance.sourceId ? { sourceId: provenance.sourceId } : {}),
        author: provenance.author.trim() || 'unknown',
        createdAt: provenance.createdAt ?? at
      },
      at,
      ...(notes ? { notes } : {})
    }
    const updated: SkillRecord = {
      ...record,
      currentVersion: nextVersion.version,
      versions: [...record.versions, nextVersion],
      updatedAt: at
    }
    this.skills.set(id, { record: updated })
    return cloneSkillRecord(updated)
  }

  /**
   * Promotes a candidate skill version only when the linked experiment has
   * passed the OA-013 evaluation gate and is promoted (or evaluated). If the
   * experiment was rejected, promotion is refused.
   */
  promoteWithExperiment(
    id: string,
    experimentId: string,
    tracker: Pick<ExperimentTracker, 'get'>,
    input: SkillUpdateInput
  ): SkillRecord {
    const experiment: ExperimentRecord | undefined = tracker.get(experimentId)
    if (!experiment) throw new SkillError('not_found', `Experiment not found: ${experimentId}`)
    if (experiment.status !== 'evaluated' && experiment.status !== 'promoted') {
      throw new SkillError(
        'experiment_gate',
        `Experiment ${experimentId} is ${experiment.status}; only an evaluated/promoted experiment may update a skill`
      )
    }
    return this.update(id, { ...input, experimentId })
  }

  setStatus(id: string, status: SkillStatus): SkillRecord {
    const stored = this.require(id)
    const at = this.now()
    stored.record = { ...stored.record, status, updatedAt: at }
    return cloneSkillRecord(stored.record)
  }

  delete(id: string): boolean {
    return this.skills.delete(id)
  }

  /** Validates that every declared dependency exists (by name) with a compatible version. */
  resolveDependencies(id: string): { readonly resolved: readonly string[]; readonly missing: readonly string[] } {
    const record = this.require(id).record
    const current = record.versions[record.versions.length - 1]
    const resolved: string[] = []
    const missing: string[] = []
    for (const dependency of current?.metadata.dependencies ?? []) {
      const found = [...this.skills.values()].find((stored) => {
        const candidate = stored.record
        if (candidate.name !== dependency.name && candidate.id !== dependency.name) return false
        if (candidate.status !== 'active') return false
        const version = candidate.versions[candidate.versions.length - 1]?.metadata.version
        return dependency.version === undefined || version === dependency.version
      })
      if (found) resolved.push(found.record.id)
      else missing.push(dependency.name)
    }
    return { resolved, missing }
  }

  exportState(): {
    readonly version: typeof SKILL_VERSIONING_VERSION
    readonly skills: readonly SkillRecord[]
  } {
    return {
      version: SKILL_VERSIONING_VERSION,
      skills: [...this.skills.values()].map((stored) => cloneSkillRecord(stored.record))
    }
  }

  loadState(state: { readonly version: number; readonly skills: readonly SkillRecord[] }): number {
    if (state.version !== SKILL_VERSIONING_VERSION || !Array.isArray(state.skills)) {
      throw new SkillError('invalid', 'Unsupported skill registry state')
    }
    this.skills.clear()
    for (const record of state.skills) {
      if (!record?.id || !Array.isArray(record.versions) || record.versions.length === 0) continue
      this.skills.set(record.id, { record: cloneSkillRecord(record) })
    }
    return this.skills.size
  }
}

/**
 * Mirrors a skill's current version into an OA-008 procedural memory record.
 * Callers pass the memory store; content is bounded and prefixed with the
 * skill id so retrieval can attribute it.
 */
export function proceduralMemoryForSkill(skill: SkillRecord): {
  readonly layer: 'procedural'
  readonly content: string
  readonly tags: readonly string[]
  readonly provenance: { readonly origin: 'skill'; readonly sourceId: string; readonly confidence: number }
} {
  const version = skill.versions[skill.versions.length - 1]
  const content =
    `[${skill.id}@v${skill.currentVersion}] ${version?.metadata.description ?? skill.name}\n${version?.content ?? ''}`.slice(
      0,
      2000
    )
  return {
    layer: 'procedural',
    content,
    tags: ['skill', skill.id, ...(version?.metadata.tags ?? [])],
    provenance: { origin: 'skill', sourceId: skill.id, confidence: 0.8 }
  }
}
