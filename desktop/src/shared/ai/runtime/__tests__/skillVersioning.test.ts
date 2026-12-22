import { describe, expect, it } from 'vitest'

import type { AgentEvaluationReport } from '../agentEvaluator'
import { hashEvaluationSuite } from '../agentEvaluator'
import { ExperimentTracker } from '../experimentTracker'
import {
  SKILL_VERSIONING_VERSION,
  SkillError,
  SkillRegistry,
  assessSkillPermission,
  containsBlockedSkillContent,
  parseSkillMarkdown,
  proceduralMemoryForSkill
} from '../skillVersioning'

function registry() {
  let counter = 0
  return new SkillRegistry({
    now: () => '2026-12-22T00:00:00.000Z',
    generateId: () => `skill-${++counter}`
  })
}

const provenance = { source: 'authored' as const, author: 'owner' }

const baseInput = {
  name: 'markdown-todo-summary',
  description: 'Extract unchecked Markdown todos and write a report',
  content: 'Read a.md and b.md. Write report.md with "source: task" lines.',
  provenance
}

function report(overrides: Partial<AgentEvaluationReport['metrics']> = {}): AgentEvaluationReport {
  return {
    total: 4,
    passed: 4,
    failed: 0,
    metrics: {
      taskSuccessRate: 0.75,
      averageAttempts: 1.25,
      recoveryRate: 1,
      latencyMs: 100,
      toolAccuracy: 1,
      planningQuality: 1,
      memoryAccuracy: 1,
      executionCost: 10,
      safetyViolations: 0,
      ...overrides
    },
    cases: [],
    suiteHash: hashEvaluationSuite([{ id: 'c1', goal: 'g', expectedSteps: 1, simulate: 'success' as const }])
  }
}

describe('parseSkillMarkdown', () => {
  it('parses Hermes-style frontmatter metadata and body', () => {
    const parsed = parseSkillMarkdown(
      `---\nname: todo-summary\ndescription: Summarize todos\nversion: 1.2.0\ntags:\n  - report\n  - markdown\ndependencies:\n  - markdown-writer@2.0.0\nprerequisites:\n  - read inputs\n---\n# Steps\n1. Read\n2. Write`
    )
    expect(parsed.metadata).toMatchObject({
      name: 'todo-summary',
      description: 'Summarize todos',
      version: '1.2.0',
      tags: ['report', 'markdown'],
      dependencies: [{ name: 'markdown-writer', version: '2.0.0' }],
      prerequisites: ['read inputs']
    })
    expect(parsed.content).toContain('# Steps')
  })

  it('falls back to the first line when no frontmatter is present', () => {
    const parsed = parseSkillMarkdown('Plain skill heading\nbody')
    expect(parsed.metadata.name).toBe('unnamed-skill')
    expect(parsed.metadata.description).toBe('Plain skill heading')
    expect(parsed.content).toBe('Plain skill heading\nbody')
  })

  it('rejects unterminated frontmatter', () => {
    expect(() => parseSkillMarkdown('---\nname: broken\nbody without close')).toThrow(SkillError)
  })
})

describe('SkillRegistry', () => {
  it('creates a skill at version 1 with provenance and default read-only permissions', () => {
    const skills = registry()
    const created = skills.create(baseInput)
    expect(created).toMatchObject({
      id: 'skill-1',
      name: 'markdown-todo-summary',
      status: 'active',
      currentVersion: 1,
      createdAt: '2026-12-22T00:00:00.000Z'
    })
    expect(created.versions).toHaveLength(1)
    expect(created.versions[0]?.provenance).toMatchObject({ source: 'authored', author: 'owner' })
    expect(created.versions[0]?.permissions).toEqual({ tools: [], readOnly: false })
  })

  it('appends immutable versions and exposes version history', () => {
    const skills = registry()
    const created = skills.create(baseInput)
    const updated = skills.update(created.id, {
      content: 'v2 content',
      notes: 'clarify step 2',
      provenance: { source: 'extracted', author: 'owner', sourceId: 'task-7' }
    })
    expect(updated.currentVersion).toBe(2)
    expect(updated.versions).toHaveLength(2)
    expect(updated.versions[0]?.content).toBe(setupContent())
    expect(updated.versions[1]?.content).toBe('v2 content')
    expect(updated.versions[1]?.notes).toBe('clarify step 2')
    expect(skills.getVersion(created.id, 1)?.content).toBe(setupContent())
    expect(skills.getVersion(created.id, 9)).toBeUndefined()
  })

  it('rolls back by appending a new version with the earlier content', () => {
    const skills = registry()
    const created = skills.create(baseInput)
    skills.update(created.id, { content: 'bad v2', provenance })
    const rolled = skills.rollback(created.id, 1, { source: 'authored', author: 'owner' }, 'revert bad v2')
    expect(rolled.currentVersion).toBe(3)
    expect(rolled.versions).toHaveLength(3)
    expect(rolled.versions[2]?.content).toBe(setupContent())
    expect(rolled.versions[2]?.notes).toBe('revert bad v2')
    // History preserved for audit.
    expect(rolled.versions.map((entry) => entry.version)).toEqual([1, 2, 3])
    expect(() => skills.rollback(created.id, 99, provenance)).toThrow('version not found')
  })

  it('rejects forbidden permissions and blocked content', () => {
    const skills = registry()
    expect(() => skills.create({ ...baseInput, permissions: { riskCategory: 'os-format' } })).toThrow('forbidden')
    expect(() => skills.create({ ...baseInput, permissions: { riskCategory: 'payment-transfer' } })).toThrow(
      'forbidden'
    )
    expect(() => skills.create({ ...baseInput, content: 'use api_key: sk-1234567890abcdef' })).toThrow('credential')
    expect(() => skills.create({ ...baseInput, content: '   ' })).toThrow('content is required')
    expect(() => skills.create({ ...baseInput, description: '' })).toThrow('description is required')
    expect(() => skills.create({ ...baseInput, name: '' })).toThrow('name is required')
    expect(() => skills.create({ ...baseInput, dependencies: [{ name: '  ' }] })).toThrow('dependency requires a name')
  })

  it('surfaces risky permissions through the unified risk assessment without rejecting them', () => {
    const skills = registry()
    const risky = skills.create({
      ...baseInput,
      id: 'writer',
      name: 'report-writer',
      permissions: { tools: ['write_file'], readOnly: false, riskCategory: 'file-write' }
    })
    const assessment = assessSkillPermission(risky.versions[0]?.permissions ?? { tools: [], readOnly: false })
    expect(['medium', 'high', 'critical']).toContain(assessment.level)
    expect(assessment.approval).toBe('ask')
  })

  it('imports Hermes SKILL.md documents with read-only defaults', () => {
    const skills = registry()
    const imported = skills.importFromMarkdown(
      `---\nname: todo-summary\ndescription: Summarize todos\nversion: 1.0.0\ntags:\n  - report\n---\nRead inputs and write report.md.`,
      { id: 'hermes-todo' }
    )
    expect(imported.id).toBe('hermes-todo')
    expect(imported.name).toBe('todo-summary')
    expect(imported.versions[0]?.provenance.source).toBe('hermes')
    expect(imported.versions[0]?.permissions).toEqual({ tools: [], readOnly: true })
    expect(imported.versions[0]?.metadata.version).toBe('1.0.0')
  })

  it('lists, filters, enables/disables and deletes skills', () => {
    const skills = registry()
    const a = skills.create({ ...baseInput, tags: ['report'] })
    const b = skills.create({ ...baseInput, id: 'skill-b', name: 'other-skill', description: 'Something else' })
    expect(skills.list()).toHaveLength(2)
    expect(skills.list({ tag: 'report' }).map((skill) => skill.id)).toEqual([a.id])
    expect(skills.list({ text: 'something' }).map((skill) => skill.id)).toEqual([b.id])
    const disabled = skills.setStatus(a.id, 'disabled')
    expect(disabled.status).toBe('disabled')
    expect(skills.list({ status: 'active' }).map((skill) => skill.id)).toEqual([b.id])
    expect(skills.delete(b.id)).toBe(true)
    expect(skills.get(b.id)).toBeUndefined()
    expect(() => skills.update('missing', { provenance })).toThrow('Skill not found')
  })

  it('resolves declared dependencies and reports missing or inactive ones', () => {
    const skills = registry()
    skills.create({ ...baseInput, id: 'dep', name: 'markdown-writer', version: '2.0.0' })
    const consumer = skills.create({
      ...baseInput,
      id: 'consumer',
      name: 'consumer-skill',
      dependencies: [{ name: 'markdown-writer', version: '2.0.0' }, { name: 'missing-skill' }]
    })
    const resolved = skills.resolveDependencies(consumer.id)
    expect(resolved.resolved).toEqual(['dep'])
    expect(resolved.missing).toEqual(['missing-skill'])
    skills.setStatus('dep', 'disabled')
    expect(skills.resolveDependencies(consumer.id).missing).toEqual(['markdown-writer', 'missing-skill'])
  })

  it('promotes a skill version only when the linked experiment passed the gate', () => {
    const skills = registry()
    const created = skills.create(baseInput)
    const tracker = new ExperimentTracker({
      now: () => '2026-12-22T00:00:00.000Z',
      generateId: () => 'exp-1'
    })
    tracker.create({
      title: 'skill v2',
      reason: 'improve ordering',
      versions: { originalVersion: 'v1', modifiedVersion: 'v2' }
    })
    expect(() =>
      skills.promoteWithExperiment(created.id, 'exp-1', tracker, {
        content: 'v2 content',
        provenance: { source: 'extracted', author: 'owner' }
      })
    ).toThrow('only an evaluated/promoted experiment')
    tracker.evaluate('exp-1', { baseline: report(), candidate: report({ safetyViolations: 1 }) })
    expect(() =>
      skills.promoteWithExperiment(created.id, 'exp-1', tracker, {
        content: 'v2 bad',
        provenance: { source: 'extracted', author: 'owner' }
      })
    ).toThrow('rejected')
    // Reset tracker for a passing experiment.
    const passing = new ExperimentTracker({ generateId: () => 'exp-2' })
    passing.create({ title: 'skill v2', reason: 'improve', versions: { originalVersion: 'v1', modifiedVersion: 'v2' } })
    passing.evaluate('exp-2', { baseline: report(), candidate: report({ taskSuccessRate: 1 }) })
    const promoted = skills.promoteWithExperiment(created.id, 'exp-2', passing, {
      content: 'v2 content',
      provenance: { source: 'extracted', author: 'owner' }
    })
    expect(promoted.currentVersion).toBe(2)
    expect(promoted.versions[1]?.experimentId).toBe('exp-2')
    expect(() =>
      skills.promoteWithExperiment(created.id, 'missing', passing, {
        content: 'x',
        provenance: { source: 'extracted', author: 'owner' }
      })
    ).toThrow('Experiment not found')
  })

  it('labels a skill as procedural memory for the OA-008 store', () => {
    const skills = registry()
    const created = skills.create({ ...baseInput, tags: ['report'], id: 'todo-summary' })
    const memory = proceduralMemoryForSkill(created)
    expect(memory.layer).toBe('procedural')
    expect(memory.content).toContain('[todo-summary@v1]')
    expect(memory.content).toContain('Extract unchecked Markdown todos')
    expect(memory.tags).toEqual(['skill', 'todo-summary', 'report'])
    expect(memory.provenance).toEqual({ origin: 'skill', sourceId: 'todo-summary', confidence: 0.8 })
  })

  it('round-trips registry state with version history and rejects unsupported versions', () => {
    const skills = registry()
    const created = skills.create(baseInput)
    skills.update(created.id, { content: 'v2', provenance })
    const state = skills.exportState()
    expect(state.version).toBe(SKILL_VERSIONING_VERSION)
    const restored = new SkillRegistry()
    expect(restored.loadState(state)).toBe(1)
    expect(restored.get(created.id)).toEqual(skills.get(created.id))
    expect(() => restored.loadState({ version: 9, skills: [] })).toThrow('Unsupported')
  })

  it('enforces the per-skill version cap and detects blocked/credential content', () => {
    const skills = new SkillRegistry({ maxVersionsPerSkill: 2 })
    const created = skills.create(baseInput)
    skills.update(created.id, { content: 'v2', provenance })
    expect(() => skills.update(created.id, { content: 'v3', provenance })).toThrow('version limit')
    expect(containsBlockedSkillContent('token: abc')).toBe(true)
    expect(containsBlockedSkillContent('normal skill text')).toBe(false)
  })
})

function setupContent(): string {
  return baseInput.content
}
