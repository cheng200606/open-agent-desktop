import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  cleanupInterruptedCommit,
  commitApprovedWrite,
  createApprovalRequest,
  hashContent,
  precheckCommit,
  reconcileCommitOnRestart,
  type CommitApprovedInput
} from '../commitGate'

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  return { ...actual, default: { ...actual } }
})

let sandbox: string
let sourceRoot: string
let targetRoot: string

beforeEach(() => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'oad-commit-'))
  sourceRoot = path.join(sandbox, 'source')
  targetRoot = path.join(sandbox, 'target')
  fs.mkdirSync(sourceRoot)
  fs.mkdirSync(targetRoot)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(sandbox, { recursive: true, force: true })
})

const CANDIDATE = ['a.md: Check invoice 842', 'a.md: Review quote 317', 'b.md: Schedule demo 625'].join('\n')

function buildSources() {
  const a = '- [ ] Check invoice 842\n- [x] Archive 011\n- [ ] Review quote 317\n'
  const b = '- [ ] Schedule demo 625\n'
  fs.writeFileSync(path.join(sourceRoot, 'a.md'), a)
  fs.writeFileSync(path.join(sourceRoot, 'b.md'), b)
  return [
    { name: 'a.md', sha256: hashContent(a) },
    { name: 'b.md', sha256: hashContent(b) }
  ]
}

function baseInput(): CommitApprovedInput {
  const sources = buildSources()
  const approval = createApprovalRequest({
    taskId: 'task-1',
    revision: 4,
    targetPath: 'report.md',
    candidateContent: CANDIDATE,
    baseContent: null,
    sources,
    approvalId: 'approval-1'
  })
  return {
    approval,
    approvalOwnerId: 'task-1',
    expectedRevision: 4,
    targetRoot,
    sourceRoot,
    candidateContent: CANDIDATE,
    usedApprovalIds: new Set()
  }
}

describe('approval-bound atomic commit', () => {
  it('retains an edited temporary file and ignores unrelated copies on restart', () => {
    const input = baseInput()
    const sibling = path.join(targetRoot, '.report.md.999.abcdefabcdef.tmp')
    fs.writeFileSync(sibling, CANDIDATE)
    const onTempCreated = vi.fn<NonNullable<CommitApprovedInput['onTempCreated']>>()
    const result = commitApprovedWrite({ ...input, onTempCreated })
    expect(result.ok).toBe(true)
    const [temp] = onTempCreated.mock.calls[0]
    const file = path.join(targetRoot, `.report.md.${temp.suffix}.tmp`)
    fs.renameSync(path.join(targetRoot, 'report.md'), file)
    const cleanup = () => cleanupInterruptedCommit(targetRoot, 'report.md', input.approval.candidateHash, temp)
    fs.writeFileSync(file, 'external change')
    expect(cleanup).toThrow('changed')
    expect(fs.readFileSync(file, 'utf8')).toBe('external change')
    fs.writeFileSync(file, CANDIDATE)
    cleanup()
    expect(fs.readdirSync(targetRoot)).toEqual([path.basename(sibling)])
    fs.renameSync(sibling, file)
    expect(cleanup).toThrow('changed')
    expect(fs.readFileSync(file, 'utf8')).toBe(CANDIDATE)
  })

  it('writes a new report atomically, reads it back and leaves no temp files', () => {
    const input = baseInput()
    const result = commitApprovedWrite(input)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.sha256).toBe(hashContent(CANDIDATE))
      expect(result.bytes).toBe(Buffer.byteLength(CANDIDATE))
    }
    expect(fs.readFileSync(path.join(targetRoot, 'report.md'), 'utf8')).toBe(CANDIDATE)
    expect(fs.readdirSync(targetRoot)).toEqual(['report.md'])
    expect(input.approval.baseHash).toBeNull()
    expect(input.approval.diff).toContain('+a.md: Check invoice 842')
  })

  it('invalidates an approval when the task revision changed (old approval replay)', () => {
    const input = baseInput()
    const stale = precheckCommit({ ...input, expectedRevision: 5 })
    expect(stale.ok).toBe(false)
    if (!stale.ok) expect(stale.code).toBe('approval_stale')
    const result = commitApprovedWrite({ ...input, expectedRevision: 5 })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('approval_stale')
    expect(fs.existsSync(path.join(targetRoot, 'report.md'))).toBe(false)
  })

  it('rejects a double approve / used approval without touching the disk again', () => {
    const sharedUsed = new Set<string>()
    const input = baseInput()
    const first = commitApprovedWrite({ ...input, usedApprovalIds: sharedUsed })
    expect(first.ok).toBe(true)
    const before = fs.statSync(path.join(targetRoot, 'report.md')).mtimeMs
    const second = commitApprovedWrite({ ...input, usedApprovalIds: sharedUsed })
    expect(second.ok).toBe(false)
    if (!second.ok) expect(second.code).toBe('approval_replayed')
    expect(fs.statSync(path.join(targetRoot, 'report.md')).mtimeMs).toBe(before)
  })

  it('rejects candidate content changed after preview', () => {
    const input = baseInput()
    const result = commitApprovedWrite({ ...input, candidateContent: `${CANDIDATE}\n+ extra` })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('candidate_changed')
    expect(fs.existsSync(path.join(targetRoot, 'report.md'))).toBe(false)
  })

  it('rejects when an input file changed after preview', () => {
    const input = baseInput()
    fs.writeFileSync(path.join(sourceRoot, 'a.md'), '- [ ] Tampered\n')
    const result = commitApprovedWrite(input)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('input_changed')
    expect(fs.existsSync(path.join(targetRoot, 'report.md'))).toBe(false)
  })

  it('does not replace one of its own input files even with a matching baseline', () => {
    const input = baseInput()
    const original = fs.readFileSync(path.join(sourceRoot, 'a.md'), 'utf8')
    const approval = createApprovalRequest({
      ...input.approval,
      targetPath: 'a.md',
      baseContent: original
    })
    const result = commitApprovedWrite({ ...input, targetRoot: sourceRoot, approval })
    expect(result).toMatchObject({ ok: false, code: 'input_changed', targetWritten: false })
    expect(fs.readFileSync(path.join(sourceRoot, 'a.md'), 'utf8')).toBe(original)
  })

  it('never silently overwrites an existing target whose content changed', () => {
    fs.writeFileSync(path.join(targetRoot, 'report.md'), 'user-edited content')
    const input = baseInput()
    const result = commitApprovedWrite(input)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('target_changed')
    expect(fs.readFileSync(path.join(targetRoot, 'report.md'), 'utf8')).toBe('user-edited content')
  })

  it('refuses a new-file approval when the target appeared in the meantime', () => {
    const input = baseInput()
    fs.writeFileSync(path.join(targetRoot, 'report.md'), 'appeared')
    const result = commitApprovedWrite(input)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('target_changed')
    expect(fs.readFileSync(path.join(targetRoot, 'report.md'), 'utf8')).toBe('appeared')
  })

  it('replaces an existing target only when its baseline hash still matches', () => {
    fs.writeFileSync(path.join(targetRoot, 'report.md'), 'old report')
    const sources = buildSources()
    const approval = createApprovalRequest({
      taskId: 'task-1',
      revision: 4,
      targetPath: 'report.md',
      candidateContent: CANDIDATE,
      baseContent: 'old report',
      sources,
      approvalId: 'approval-existing'
    })
    const input: CommitApprovedInput = {
      approval,
      approvalOwnerId: 'task-1',
      expectedRevision: 4,
      targetRoot,
      sourceRoot,
      candidateContent: CANDIDATE,
      usedApprovalIds: new Set()
    }
    const result = commitApprovedWrite(input)
    expect(result.ok).toBe(true)
    expect(fs.readFileSync(path.join(targetRoot, 'report.md'), 'utf8')).toBe(CANDIDATE)
    expect(fs.readdirSync(targetRoot)).toEqual(['report.md'])
  })

  it('simulates a full disk: fails cleanly with no partial target and no temp leftovers', () => {
    const input = { ...baseInput(), faults: new Set(['temp_write_enospc' as const]) }
    const result = commitApprovedWrite(input)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('disk_full')
    expect(fs.readdirSync(targetRoot)).toEqual([])
  })

  it('writes the entire approved report even when the first write accepts only a prefix', () => {
    const input = baseInput()
    const write = fs.writeSync
    vi.spyOn(fs, 'writeSync').mockImplementationOnce((fd) => write(fd, Buffer.from(CANDIDATE).subarray(0, 7)))
    const outcome = commitApprovedWrite(input)
    expect(fs.readFileSync(path.join(targetRoot, 'report.md'), 'utf8')).toBe(CANDIDATE)
    expect(outcome.ok).toBe(true)
  })

  it('preserves the original file and cleans up the temp file if flushing fails', () => {
    const input = baseInput()
    fs.writeFileSync(path.join(targetRoot, 'report.md'), 'old report')
    const approval = createApprovalRequest({ ...input.approval, baseContent: 'old report' })
    vi.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('No space while flushing'), { code: 'ENOSPC' })
    })
    const outcome = commitApprovedWrite({ ...input, approval })
    expect(outcome).toMatchObject({ ok: false, code: 'disk_full', targetWritten: false })
    expect(fs.readFileSync(path.join(targetRoot, 'report.md'), 'utf8')).toBe('old report')
    expect(fs.readdirSync(targetRoot)).toEqual(['report.md'])
  })

  it('distinguishes a post-rename exception from a failure before the target was written', () => {
    const input = baseInput()
    const outcome = commitApprovedWrite({
      ...input,
      faults: new Set(['after_rename']),
      afterRename: () => {
        throw new Error('Lost access after the rename')
      }
    })
    expect(outcome).toMatchObject({ ok: false, code: 'write_failed', targetWritten: true })
    expect(fs.readFileSync(path.join(targetRoot, 'report.md'), 'utf8')).toBe(CANDIDATE)
    expect(commitApprovedWrite(input)).toMatchObject({ ok: false, code: 'approval_replayed' })
  })

  it('requests a manual check if the target is now a directory', () => {
    const { approval } = baseInput()
    fs.mkdirSync(path.join(targetRoot, 'report.md'))
    expect(reconcileCommitOnRestart({ ...approval, targetRoot }).outcome).toBe('manual_check')
    expect(fs.statSync(path.join(targetRoot, 'report.md')).isDirectory()).toBe(true)
  })

  it('injected failure before rename leaves the target untouched and cleans the temp file', () => {
    const input = { ...baseInput(), faults: new Set(['before_rename' as const]) }
    const result = commitApprovedWrite(input)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('write_failed')
    expect(fs.readdirSync(targetRoot)).toEqual([])
  })

  it('recovers from crash after rename without rewriting and reports committed on restart', () => {
    let hookCalled = 0
    const input: CommitApprovedInput = {
      ...baseInput(),
      faults: new Set(['after_rename']),
      afterRename: () => {
        hookCalled += 1
      }
    }
    const unknown = commitApprovedWrite(input)
    expect(hookCalled).toBe(1)
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) {
      expect(unknown.targetWritten).toBe(true)
    }
    expect(fs.readFileSync(path.join(targetRoot, 'report.md'), 'utf8')).toBe(CANDIDATE)

    const reconciled = reconcileCommitOnRestart({
      targetRoot,
      targetPath: 'report.md',
      candidateHash: hashContent(CANDIDATE),
      baseHash: null
    })
    expect(reconciled.outcome).toBe('committed')

    // Retrying with the same approval must not write twice.
    const retry = commitApprovedWrite({ ...input, faults: undefined })
    expect(retry.ok).toBe(false)
    if (!retry.ok) expect(retry.code).toBe('approval_replayed')
    expect(
      reconcileCommitOnRestart({
        targetRoot,
        targetPath: 'report.md',
        candidateHash: 'f'.repeat(64),
        baseHash: null
      }).outcome
    ).toBe('manual_check')
  })

  it('requires file identity to prove an identical-content replacement after a crash', () => {
    const input = baseInput()
    const target = path.join(targetRoot, 'report.md')
    const baseline = path.join(targetRoot, 'old.md')
    fs.writeFileSync(baseline, CANDIDATE)
    const onTempCreated = vi.fn<NonNullable<CommitApprovedInput['onTempCreated']>>()
    expect(commitApprovedWrite({ ...input, onTempCreated }).ok).toBe(true)
    const [temp] = onTempCreated.mock.calls[0]
    const intent = {
      targetRoot,
      targetPath: 'report.md',
      candidateHash: hashContent(CANDIDATE),
      baseHash: hashContent(CANDIDATE)
    }
    expect(reconcileCommitOnRestart(intent).outcome).toBe('manual_check')
    expect(reconcileCommitOnRestart({ ...intent, temp }).outcome).toBe('committed')
    fs.renameSync(target, path.join(targetRoot, `.report.md.${temp.suffix}.tmp`))
    fs.renameSync(baseline, target)
    expect(reconcileCommitOnRestart({ ...intent, temp }).outcome).toBe('not_committed')
  })

  it('reports not_committed when the baseline is unchanged and manual_check on unrelated target content', () => {
    fs.writeFileSync(path.join(targetRoot, 'report.md'), 'baseline')
    const baseHash = hashContent('baseline')
    expect(
      reconcileCommitOnRestart({
        targetRoot,
        targetPath: 'report.md',
        candidateHash: hashContent(CANDIDATE),
        baseHash
      }).outcome
    ).toBe('not_committed')

    fs.writeFileSync(path.join(targetRoot, 'report.md'), 'something else')
    expect(
      reconcileCommitOnRestart({
        targetRoot,
        targetPath: 'report.md',
        candidateHash: hashContent(CANDIDATE),
        baseHash
      }).outcome
    ).toBe('manual_check')
  })

  it('refuses traversal targets and non-markdown outputs at approval creation', () => {
    const input = baseInput()
    const traversal = commitApprovedWrite({ ...input, approval: { ...input.approval, targetPath: '../escape.md' } })
    expect(traversal.ok).toBe(false)
    expect(() =>
      createApprovalRequest({
        taskId: 'task-1',
        revision: 1,
        targetPath: 'report.txt',
        candidateContent: 'x',
        baseContent: null,
        sources: []
      })
    ).toThrow(/Markdown/)
  })

  it('honours cancellation before commit and before rename', () => {
    const before = commitApprovedWrite({ ...baseInput(), isCancelled: () => true })
    expect(before.ok).toBe(false)
    if (!before.ok) expect(before.code).toBe('cancelled_by_user')
    expect(fs.readdirSync(targetRoot)).toEqual([])

    let calls = 0
    const flips = commitApprovedWrite({
      ...baseInput(),
      isCancelled: () => {
        calls += 1
        return calls > 1
      }
    })
    expect(flips.ok).toBe(false)
    if (!flips.ok) expect(flips.code).toBe('cancelled_by_user')
    expect(fs.readdirSync(targetRoot)).toEqual([])
  })
})
