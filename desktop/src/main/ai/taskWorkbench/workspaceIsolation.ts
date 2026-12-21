/**
 * T03 — Workspace isolation for the Task Workbench.
 *
 * The ACP executor never receives the user's real directory. Authorized inputs are copied
 * into a staging workspace and every path the host later touches is resolved through the
 * checks here. Anything that cannot be proven contained (parent traversal, absolute paths,
 * symlinks, junctions, drive-relative or URI paths) is rejected.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export type WorkspaceBoundaryErrorCode =
  | 'invalid_path'
  | 'absolute_path_outside'
  | 'parent_traversal'
  | 'uri_or_home_path'
  | 'drive_relative_path'
  | 'outside_root'
  | 'symlink_or_junction'
  | 'not_a_regular_file'
  | 'input_not_allowed'
  | 'staging_inside_source'
  | 'isolation_unverified'
  | 'source_changed'
  | 'io_error'
  | 'unsupported_format'

export class WorkspaceBoundaryError extends Error {
  readonly code: WorkspaceBoundaryErrorCode
  readonly target?: string

  constructor(code: WorkspaceBoundaryErrorCode, message: string, target?: string) {
    super(message)
    this.name = 'WorkspaceBoundaryError'
    this.code = code
    this.target = target
  }
}

/**
 * Executors must prove every capability before they may touch even a staging directory
 * that contains real (copied) user input. A missing proof fails closed.
 */
export interface ExecutorIsolationCapabilities {
  /** The OS-level mechanism confines every read/write to the staging directory. */
  readonly confinesToDirectory: boolean
  /** Symbolic links and directory junctions cannot escape the staging directory. */
  readonly blocksLinks: boolean
  /** The executor cannot write outside the staging workspace (direct write denied). */
  readonly blocksDirectWrites: boolean
}

export function assertExecutorSandboxed(capabilities: ExecutorIsolationCapabilities): void {
  const missing = Object.entries(capabilities)
    .filter(([, proven]) => !proven)
    .map(([name]) => name)
  if (missing.length > 0) {
    throw new WorkspaceBoundaryError(
      'isolation_unverified',
      `Executor isolation could not be proven (${missing.join(', ')}); real directories stay disabled`
    )
  }
}

const URI_SCHEME_PATTERN = /^(?:file:|[a-zA-Z][a-zA-Z0-9+.-]*:\/\/)/i
const WINDOWS_DRIVE_ABSOLUTE_PATTERN = /^[a-zA-Z]:[\\/]/
const WINDOWS_DRIVE_RELATIVE_PATTERN = /^[a-zA-Z]:(?![\\/])/
const UNC_PATTERN = /^[\\/]{2}[^\\/]+/
const HOME_PATTERN = /^~(?:$|[\\/])/
const NUL_PATTERN = /\0/

export function assertRelativeWorkspacePath(candidate: string): string {
  if (typeof candidate !== 'string' || candidate.trim() === '' || candidate !== candidate.trim()) {
    throw new WorkspaceBoundaryError(
      'invalid_path',
      'Path must be a non-empty, untrimmed-free relative path',
      candidate
    )
  }
  if (NUL_PATTERN.test(candidate)) {
    throw new WorkspaceBoundaryError('invalid_path', 'Path contains a NUL byte', candidate)
  }
  if (URI_SCHEME_PATTERN.test(candidate)) {
    throw new WorkspaceBoundaryError('uri_or_home_path', `URI-like path is not allowed: ${candidate}`, candidate)
  }
  if (HOME_PATTERN.test(candidate)) {
    throw new WorkspaceBoundaryError('uri_or_home_path', `Home-relative path is not allowed: ${candidate}`, candidate)
  }
  if (UNC_PATTERN.test(candidate)) {
    throw new WorkspaceBoundaryError('absolute_path_outside', `UNC path is not allowed: ${candidate}`, candidate)
  }
  if (WINDOWS_DRIVE_ABSOLUTE_PATTERN.test(candidate) || path.posix.isAbsolute(candidate)) {
    throw new WorkspaceBoundaryError('absolute_path_outside', `Absolute path is not allowed: ${candidate}`, candidate)
  }
  if (WINDOWS_DRIVE_RELATIVE_PATTERN.test(candidate)) {
    throw new WorkspaceBoundaryError(
      'drive_relative_path',
      `Drive-relative path is not allowed: ${candidate}`,
      candidate
    )
  }
  const segments = candidate.split(/[\\/]+/)
  if (segments.some((segment) => segment === '..')) {
    throw new WorkspaceBoundaryError('parent_traversal', `Parent traversal is not allowed: ${candidate}`, candidate)
  }
  const normalized = segments.filter((segment) => segment !== '' && segment !== '.')
  if (normalized.length === 0) {
    throw new WorkspaceBoundaryError('invalid_path', 'Path resolves to the workspace root', candidate)
  }
  return normalized.join(path.sep)
}

/**
 * Walks every existing segment below `root` and rejects symlinks or junctions, including
 * dangling links. Fails closed on unexpected filesystem errors.
 */
function assertNoLinksAlongPath(root: string, relative: string): void {
  let current = path.resolve(root)
  const segments = relative.split(path.sep)
  for (const segment of segments) {
    current = path.join(current, segment)
    let stat: fs.Stats
    try {
      stat = fs.lstatSync(current)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return // rest of the path does not exist yet
      throw new WorkspaceBoundaryError('io_error', `Cannot inspect ${current}: ${code ?? 'unknown'}`, current)
    }
    if (stat.isSymbolicLink()) {
      throw new WorkspaceBoundaryError(
        'symlink_or_junction',
        `Links are not allowed inside the workspace: ${current}`,
        current
      )
    }
  }
}

/**
 * Resolves an existing (or yet-to-be-created) relative path inside `root`.
 * Throws WorkspaceBoundaryError on any escape attempt.
 */
export function resolveWorkspacePath(root: string, candidate: string): string {
  const relative = assertRelativeWorkspacePath(candidate)
  const resolvedRoot = path.resolve(root)
  let rootReal: string
  try {
    rootReal = fs.realpathSync.native(resolvedRoot)
  } catch (error) {
    throw new WorkspaceBoundaryError(
      'io_error',
      `Workspace root is not accessible: ${resolvedRoot} (${(error as NodeJS.ErrnoException).code ?? 'unknown'})`,
      resolvedRoot
    )
  }
  assertNoLinksAlongPath(rootReal, relative)

  const resolved = path.resolve(rootReal, relative)
  const rel = path.relative(rootReal, resolved)
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new WorkspaceBoundaryError('outside_root', `Path escapes the workspace root: ${candidate}`, candidate)
  }

  // Canonicalize the deepest existing ancestor so a link introduced after the walk is caught.
  let probe = resolved
  const missing: string[] = []
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe)
    if (parent === probe) break
    missing.unshift(path.basename(probe))
    probe = parent
  }
  if (fs.existsSync(probe)) {
    const probeReal = fs.realpathSync.native(probe)
    const canonical = path.join(probeReal, ...missing)
    const canonicalRel = path.relative(rootReal, canonical)
    if (
      canonicalRel === '' ||
      canonicalRel === '..' ||
      canonicalRel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(canonicalRel)
    ) {
      throw new WorkspaceBoundaryError(
        'outside_root',
        `Canonical path escapes the workspace root: ${candidate}`,
        candidate
      )
    }
  }
  return resolved
}

export function isPathWithinRoot(root: string, candidate: string): boolean {
  try {
    const canonicalRoot = fs.realpathSync.native(path.resolve(root))
    const resolved = path.resolve(canonicalRoot, candidate)
    let probe = resolved
    const missing: string[] = []
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe)
      if (parent === probe) return false
      missing.unshift(path.basename(probe))
      probe = parent
    }
    const canonical = path.join(fs.realpathSync.native(probe), ...missing)
    const rel = path.relative(canonicalRoot, canonical)
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  } catch {
    return false
  }
}

export function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

export function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

export interface StagedInput {
  readonly name: string
  readonly stagedPath: string
  readonly sha256: string
  readonly bytes: number
}

export interface StagingWorkspace {
  readonly root: string
  readonly inputsDir: string
  readonly inputs: readonly StagedInput[]
  readonly sourceDir: string
}

export interface StageWorkspaceOptions {
  readonly sourceDir: string
  /** Parent directory under which a fresh unique staging directory is created. */
  readonly stagingParent: string
  /** Relative input file names that are copied read-only into inputs/. */
  readonly inputNames: readonly string[]
  /** Optional deterministic subdirectory name (tests). Must not exist yet. */
  readonly name?: string
}

function assertDirectory(dir: string, label: string): string {
  let stat: fs.Stats
  try {
    stat = fs.statSync(dir)
  } catch {
    throw new WorkspaceBoundaryError('io_error', `${label} does not exist: ${dir}`, dir)
  }
  if (!stat.isDirectory()) {
    throw new WorkspaceBoundaryError('io_error', `${label} is not a directory: ${dir}`, dir)
  }
  return fs.realpathSync.native(dir)
}

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

/**
 * Copies authorized inputs from the user's directory into an isolated staging workspace.
 * The original files are only read. Their hashes are recomputed after the copy so the
 * host can detect concurrent changes.
 */
export function stageWorkspace(options: StageWorkspaceOptions): StagingWorkspace {
  const realSource = assertDirectory(options.sourceDir, 'Source directory')
  const realParent = assertDirectory(options.stagingParent, 'Staging parent')

  if (isInside(realSource, realParent)) {
    throw new WorkspaceBoundaryError(
      'staging_inside_source',
      'Staging directory must not be inside the source directory',
      realParent
    )
  }

  const dirName = options.name ?? `staging-${crypto.randomUUID()}`
  if (dirName.includes('/') || dirName.includes('\\') || dirName === '.' || dirName === '..') {
    throw new WorkspaceBoundaryError('invalid_path', 'Invalid staging directory name', dirName)
  }
  const stagingRoot = path.join(realParent, dirName)
  fs.mkdirSync(stagingRoot, { recursive: false })
  const realStaging = fs.realpathSync.native(stagingRoot)
  if (isInside(realSource, realStaging) || isInside(realStaging, realSource)) {
    throw new WorkspaceBoundaryError(
      'staging_inside_source',
      'Staging directory overlaps the source directory',
      realStaging
    )
  }

  try {
    const inputsDir = path.join(realStaging, 'inputs')
    fs.mkdirSync(inputsDir, { recursive: false })

    const seenNames = new Set<string>()
    const inputs: StagedInput[] = []
    for (const rawName of options.inputNames) {
      const relative = assertRelativeWorkspacePath(rawName)
      const baseName = path.basename(relative)
      if (baseName !== relative) {
        throw new WorkspaceBoundaryError('input_not_allowed', `Only direct input files are staged: ${rawName}`, rawName)
      }
      if (seenNames.has(baseName.toLowerCase())) {
        throw new WorkspaceBoundaryError('input_not_allowed', `Duplicate input name: ${rawName}`, rawName)
      }
      seenNames.add(baseName.toLowerCase())

      const sourceFile = resolveWorkspacePath(realSource, relative)
      const stat = fs.lstatSync(sourceFile)
      if (stat.isSymbolicLink()) {
        throw new WorkspaceBoundaryError('symlink_or_junction', `Input must not be a link: ${rawName}`, rawName)
      }
      if (!stat.isFile()) {
        throw new WorkspaceBoundaryError('not_a_regular_file', `Input must be a regular file: ${rawName}`, rawName)
      }

      const beforeHash = sha256File(sourceFile)
      const stagedPath = path.join(inputsDir, baseName)
      fs.copyFileSync(sourceFile, stagedPath, fs.constants.COPYFILE_EXCL)
      fs.chmodSync(stagedPath, 0o444)
      const stagedHash = sha256File(stagedPath)
      if (stagedHash !== beforeHash) {
        throw new WorkspaceBoundaryError('source_changed', `Input changed while staging: ${rawName}`, rawName)
      }
      const afterHash = sha256File(sourceFile)
      if (afterHash !== beforeHash) {
        throw new WorkspaceBoundaryError('source_changed', `Input changed while staging: ${rawName}`, rawName)
      }
      inputs.push({ name: baseName, stagedPath, sha256: stagedHash, bytes: stat.size })
    }

    return { root: realStaging, inputsDir, inputs, sourceDir: realSource }
  } catch (error) {
    cleanupStagingWorkspace({ root: realStaging })
    throw error
  }
}

/** Verifies the user's originals still match the hashes recorded at staging time. */
export function verifyOriginalsUnchanged(staging: Pick<StagingWorkspace, 'sourceDir' | 'inputs'>): {
  ok: boolean
  changed: string[]
} {
  const changed: string[] = []
  for (const input of staging.inputs) {
    try {
      const original = resolveWorkspacePath(staging.sourceDir, input.name)
      if (sha256File(original) !== input.sha256) changed.push(input.name)
    } catch {
      changed.push(input.name)
    }
  }
  return { ok: changed.length === 0, changed }
}

/**
 * Removes a staging workspace after the task reaches a terminal state.
 *
 * Windows may briefly hold a newly-created directory while Search or antivirus scans it.
 * A bounded retry handles those transient EPERM/EBUSY/ENOTEMPTY failures without an
 * unbounded wait in the main process.
 */
export function cleanupStagingWorkspace(staging: Pick<StagingWorkspace, 'root'>): void {
  fs.rmSync(staging.root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 })
}
