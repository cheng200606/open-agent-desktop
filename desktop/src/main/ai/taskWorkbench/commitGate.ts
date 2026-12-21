/**
 * T08 — Approval-bound, atomic commit of the validated report.
 *
 * An approval is bound to the canonical target path, the existing target hash (or the
 * absence marker), the candidate content hash and the source input hashes. Any change
 * after preview invalidates it. Commits are written to a same-directory temp file,
 * fsynced, atomically renamed, then read back and hashed. Approvals are single-use.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import {
  buildUnifiedDiff,
  type TaskApprovalRequest,
  type TaskFailureCode,
  type TaskSourceHash
} from '@shared/ai/taskWorkbench'

import { WorkspaceBoundaryError, resolveWorkspacePath, sha256File } from './workspaceIsolation'

export function hashContent(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex')
}

export interface ApprovalSourceRef extends TaskSourceHash {
  /** Relative path of the original source file inside the source directory. */
  readonly fileName?: string
}

export interface CreateApprovalInput {
  readonly taskId: string
  readonly revision: number
  readonly targetPath: string
  readonly candidateContent: string
  /** Existing target content, or null when the target does not exist yet. */
  readonly baseContent: string | null
  readonly sources: readonly TaskSourceHash[]
  readonly approvalId?: string
}

export function createApprovalRequest(input: CreateApprovalInput): TaskApprovalRequest {
  if (!input.targetPath.toLowerCase().endsWith('.md')) {
    throw new WorkspaceBoundaryError('unsupported_format', 'Only UTF-8 Markdown output is supported in v0.1')
  }
  return {
    approvalId: input.approvalId ?? crypto.randomUUID(),
    taskId: input.taskId,
    revision: input.revision,
    targetPath: input.targetPath,
    baseHash: input.baseContent === null ? null : hashContent(input.baseContent),
    candidateHash: hashContent(input.candidateContent),
    candidateContent: input.candidateContent,
    diff: buildUnifiedDiff(path.basename(input.targetPath), input.baseContent, input.candidateContent),
    sources: input.sources
  }
}

export type CommitFailureCode = Extract<
  TaskFailureCode,
  | 'approval_stale'
  | 'approval_replayed'
  | 'candidate_changed'
  | 'input_changed'
  | 'target_changed'
  | 'write_failed'
  | 'disk_full'
  | 'unsupported_format'
  | 'cancelled_by_user'
>

export interface CommitCheckContext {
  readonly approval: TaskApprovalRequest
  readonly approvalOwnerId: string
  readonly expectedRevision: number
  /** Root containing the final target file. */
  readonly targetRoot: string
  /** Root containing the original inputs referenced by approval.sources. */
  readonly sourceRoot: string
  readonly candidateContent: string
  /** Optional cancel probe checked before the atomic rename. */
  readonly isCancelled?: () => boolean
}

export type CommitPrecheck =
  | { readonly ok: true; readonly resolvedTarget: string; readonly baseContent: string | null }
  | { readonly ok: false; readonly code: CommitFailureCode; readonly message: string }

function existingTargetHash(resolvedTarget: string): { exists: boolean; sha256?: string } {
  try {
    const stat = fs.lstatSync(resolvedTarget)
    if (stat.isSymbolicLink()) {
      throw new WorkspaceBoundaryError(
        'symlink_or_junction',
        `Target must not be a link: ${resolvedTarget}`,
        resolvedTarget
      )
    }
    if (!stat.isFile()) {
      throw new WorkspaceBoundaryError(
        'not_a_regular_file',
        `Target is not a regular file: ${resolvedTarget}`,
        resolvedTarget
      )
    }
    return { exists: true, sha256: sha256File(resolvedTarget) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false }
    throw error
  }
}

function verifyInputs(approval: TaskApprovalRequest, sourceRoot: string, target: string): boolean {
  for (const source of approval.sources) {
    try {
      const resolved = resolveWorkspacePath(sourceRoot, source.name)
      if (path.relative(resolved, target) === '' || sha256File(resolved) !== source.sha256) return false
    } catch {
      return false
    }
  }
  return true
}

export function precheckCommit(context: CommitCheckContext): CommitPrecheck {
  const { approval } = context
  if (approval.taskId !== context.approvalOwnerId) {
    return { ok: false, code: 'approval_stale', message: 'Approval belongs to a different task' }
  }
  if (approval.revision !== context.expectedRevision) {
    return { ok: false, code: 'approval_stale', message: 'Task revision changed after this approval was issued' }
  }
  if (!approval.targetPath.toLowerCase().endsWith('.md')) {
    return { ok: false, code: 'unsupported_format', message: 'Only Markdown output is supported' }
  }
  if (hashContent(context.candidateContent) !== approval.candidateHash) {
    return { ok: false, code: 'candidate_changed', message: 'Candidate content changed after preview' }
  }
  let resolvedTarget: string
  try {
    resolvedTarget = resolveWorkspacePath(context.targetRoot, approval.targetPath)
  } catch (error) {
    return { ok: false, code: 'write_failed', message: (error as Error).message }
  }
  if (!verifyInputs(approval, context.sourceRoot, resolvedTarget)) {
    return { ok: false, code: 'input_changed', message: 'An input file changed or overlaps the output file' }
  }

  let target: { exists: boolean; sha256?: string }
  try {
    target = existingTargetHash(resolvedTarget)
  } catch (error) {
    return { ok: false, code: 'target_changed', message: (error as Error).message }
  }

  if (approval.baseHash === null) {
    if (target.exists) {
      return {
        ok: false,
        code: 'target_changed',
        message: 'Target file already exists but the preview assumed it was new'
      }
    }
  } else if (!target.exists || target.sha256 !== approval.baseHash) {
    return { ok: false, code: 'target_changed', message: 'Existing target file changed after the preview' }
  }

  let baseContent: string | null = null
  if (target.exists) {
    try {
      baseContent = fs.readFileSync(resolvedTarget, 'utf8')
    } catch (error) {
      return { ok: false, code: 'target_changed', message: (error as Error).message }
    }
  }
  return { ok: true, resolvedTarget, baseContent }
}

export type CommitFaultPoint = 'temp_write_enospc' | 'before_rename' | 'after_rename'

export interface CommitTemp {
  readonly suffix: string
  readonly identity: string
}

function fileIdentity(stat: fs.BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
}

function resolveCommitTemp(root: string, target: string, temp: CommitTemp): string {
  if (!/^\d+\.[a-f0-9]{12}$/.test(temp.suffix) || path.relative(root, fs.realpathSync.native(root)) !== '') {
    throw new Error('Invalid temporary file or changed workspace')
  }
  const relative = path.join(path.dirname(target), `.${path.basename(target)}.${temp.suffix}.tmp`)
  return resolveWorkspacePath(root, relative)
}

/** Remove only the file opened for this approval, never a directory-wide name match. */
export function cleanupInterruptedCommit(root: string, target: string, hash: string, temp: CommitTemp): void {
  const file = resolveCommitTemp(root, target, temp)
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile() || stat.nlink !== 1n || fileIdentity(stat) !== temp.identity || sha256File(file) !== hash) {
    throw new Error('Interrupted temporary file changed')
  }
  fs.unlinkSync(file)
}

export interface CommitApprovedInput extends CommitCheckContext {
  readonly onTempCreated?: (temp: CommitTemp) => void
  /** Set of approval ids already consumed; mutated before a temporary file is opened. */
  readonly usedApprovalIds: Set<string>
  readonly faults?: ReadonlySet<CommitFaultPoint>
  /** Optional post-rename hook used by tests to simulate a crash before recording success. */
  readonly afterRename?: () => void
}

export type CommitOutcome =
  | { readonly ok: true; readonly targetPath: string; readonly sha256: string; readonly bytes: number }
  | {
      readonly ok: false
      readonly code: CommitFailureCode
      readonly message: string
      /** True when the target may already have been replaced; caller must reconcile, never blindly retry. */
      readonly targetWritten: boolean
      readonly sha256?: string
    }

function fail(code: CommitFailureCode, message: string, targetWritten = false, sha256?: string): CommitOutcome {
  return { ok: false, code, message, targetWritten, ...(sha256 ? { sha256 } : {}) }
}

export function commitApprovedWrite(input: CommitApprovedInput): CommitOutcome {
  const { approval } = input
  if (input.usedApprovalIds.has(approval.approvalId)) {
    return fail('approval_replayed', 'This approval was already used; request a new approval to write again')
  }
  if (input.isCancelled?.()) {
    return fail('cancelled_by_user', 'Task was cancelled before commit')
  }

  let precheck: CommitPrecheck
  try {
    precheck = precheckCommit(input)
  } catch (error) {
    return fail('write_failed', (error as Error).message)
  }
  if (!precheck.ok) return fail(precheck.code, precheck.message)

  const targetDir = path.dirname(precheck.resolvedTarget)
  if (!fs.existsSync(targetDir)) {
    return fail('write_failed', `Target directory does not exist: ${targetDir}`)
  }

  const suffix = `${process.pid}.${crypto.randomBytes(6).toString('hex')}`
  const tempPath = path.join(targetDir, `.${path.basename(precheck.resolvedTarget)}.${suffix}.tmp`)
  const contentBuffer = Buffer.from(input.candidateContent, 'utf8')

  // Consume the approval before touching the filesystem so a crash cannot allow replay.
  input.usedApprovalIds.add(approval.approvalId)

  let tempCreated = false
  let targetWritten = false
  try {
    const fd = fs.openSync(tempPath, 'wx', 0o600)
    tempCreated = true
    try {
      input.onTempCreated?.({ suffix, identity: fileIdentity(fs.fstatSync(fd, { bigint: true })) })
      if (input.faults?.has('temp_write_enospc')) {
        throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' })
      }
      let offset = 0
      while (offset < contentBuffer.length) {
        const written = fs.writeSync(fd, contentBuffer, offset, contentBuffer.length - offset, offset)
        if (!written) throw new Error('No bytes written to the temporary report')
        offset += written
      }
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    // Re-check immediately before the rename to narrow the TOCTOU window.
    const recheck = precheckCommit(input)
    if (!recheck.ok) return fail(recheck.code, recheck.message)
    if (recheck.resolvedTarget !== precheck.resolvedTarget) {
      return fail('target_changed', 'The target directory changed before commit')
    }
    if (input.isCancelled?.()) {
      return fail('cancelled_by_user', 'Task was cancelled before commit')
    }
    if (input.faults?.has('before_rename')) {
      return fail('write_failed', 'Injected failure before rename')
    }

    fs.renameSync(tempPath, precheck.resolvedTarget)
    targetWritten = true

    if (input.faults?.has('after_rename')) {
      input.afterRename?.()
      return fail('write_failed', 'Commit state unknown after rename; reconcile on restart', true)
    }

    const readBack = existingTargetHash(precheck.resolvedTarget).sha256
    if (readBack !== approval.candidateHash) {
      return fail('write_failed', 'Read-back hash does not match the approved candidate', true, readBack)
    }
    return { ok: true, targetPath: approval.targetPath, sha256: readBack, bytes: contentBuffer.length }
  } catch (error) {
    const err = error as NodeJS.ErrnoException
    if (targetWritten)
      return fail('write_failed', 'Report replaced but verification failed; reconcile before retrying', true)
    if (err.code === 'ENOSPC') return fail('disk_full', 'Disk is full; target file was not modified')
    return fail('write_failed', err.message)
  } finally {
    if (tempCreated && !targetWritten) {
      try {
        fs.rmSync(tempPath, { force: true })
      } catch {
        // best effort cleanup
      }
    }
  }
}

export type ReconcileOutcome = 'committed' | 'not_committed' | 'manual_check'

/**
 * Restart reconciliation: compares disk state against the recorded hashes. Never writes.
 */
export function reconcileCommitOnRestart(input: {
  targetRoot: string
  targetPath: string
  candidateHash: string
  baseHash: string | null
  temp?: CommitTemp
}): { outcome: ReconcileOutcome; detail: string } {
  let target: ReturnType<typeof existingTargetHash>
  try {
    const destination = resolveWorkspacePath(input.targetRoot, input.targetPath)
    target = existingTargetHash(destination)
    // Equal hashes alone cannot show whether the atomic rename happened.
    if (target.exists && target.sha256 === input.candidateHash && input.baseHash === input.candidateHash) {
      if (input.temp) {
        const tempPath = resolveCommitTemp(input.targetRoot, input.targetPath, input.temp)
        const stat = fs.lstatSync(tempPath, { bigint: true, throwIfNoEntry: false })
        if (stat && stat.isFile() && fileIdentity(stat) === input.temp.identity) {
          return { outcome: 'not_committed', detail: 'Approved temporary file has not been renamed' }
        }
        if (!stat && fileIdentity(fs.lstatSync(destination, { bigint: true })) === input.temp.identity) {
          return { outcome: 'committed', detail: 'Target identity and content match the approved replacement' }
        }
      }
      return { outcome: 'manual_check', detail: 'Identical content without proof of replacement' }
    }
  } catch (error) {
    return { outcome: 'manual_check', detail: (error as Error).message }
  }
  if (target.exists && target.sha256 === input.candidateHash) {
    return { outcome: 'committed', detail: 'Target on disk matches the approved candidate hash' }
  }
  if (input.baseHash === null) {
    if (!target.exists) return { outcome: 'not_committed', detail: 'Target does not exist; commit never landed' }
    return { outcome: 'manual_check', detail: 'Target exists with unrelated content; inspect before retrying' }
  }
  if (target.exists && target.sha256 === input.baseHash) {
    return { outcome: 'not_committed', detail: 'Target still matches the pre-commit baseline' }
  }
  if (!target.exists) {
    return { outcome: 'manual_check', detail: 'Baseline target disappeared; inspect before retrying' }
  }
  return { outcome: 'manual_check', detail: 'Target content matches neither baseline nor candidate' }
}
