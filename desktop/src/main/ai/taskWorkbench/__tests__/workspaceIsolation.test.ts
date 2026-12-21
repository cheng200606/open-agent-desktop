import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  WorkspaceBoundaryError,
  assertExecutorSandboxed,
  cleanupStagingWorkspace,
  resolveWorkspacePath,
  sha256File,
  stageWorkspace,
  verifyOriginalsUnchanged
} from '../workspaceIsolation'

let sandbox: string
let root: string

beforeEach(() => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'oad-ws-'))
  root = path.join(sandbox, 'workspace')
  fs.mkdirSync(root)
})

afterEach(() => {
  fs.rmSync(sandbox, { recursive: true, force: true })
})

function expectBoundaryError(fn: () => unknown, code: string): void {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(WorkspaceBoundaryError)
    expect((error as WorkspaceBoundaryError).code).toBe(code)
    return
  }
  throw new Error(`expected WorkspaceBoundaryError(${code})`)
}

describe('workspaceIsolation boundary checks', () => {
  it('rejects traversal, absolute, UNC, drive-relative, URI and home paths', () => {
    expectBoundaryError(() => resolveWorkspacePath(root, '../outside.txt'), 'parent_traversal')
    expectBoundaryError(() => resolveWorkspacePath(root, 'sub/../../outside.txt'), 'parent_traversal')
    expectBoundaryError(() => resolveWorkspacePath(root, '..\\outside.txt'), 'parent_traversal')
    expectBoundaryError(() => resolveWorkspacePath(root, 'C:\\Windows\\win.ini'), 'absolute_path_outside')
    expectBoundaryError(() => resolveWorkspacePath(root, '/etc/passwd'), 'absolute_path_outside')
    expectBoundaryError(() => resolveWorkspacePath(root, '\\\\server\\share\\file.txt'), 'absolute_path_outside')
    expectBoundaryError(() => resolveWorkspacePath(root, 'C:relative.txt'), 'drive_relative_path')
    expectBoundaryError(() => resolveWorkspacePath(root, 'file:///c:/Windows/win.ini'), 'uri_or_home_path')
    expectBoundaryError(() => resolveWorkspacePath(root, '~/secret.txt'), 'uri_or_home_path')
    expectBoundaryError(() => resolveWorkspacePath(root, ''), 'invalid_path')
    expectBoundaryError(() => resolveWorkspacePath(root, '.'), 'invalid_path')
  })

  it('accepts plain and nested relative paths, including not-yet-existing ones', () => {
    expect(resolveWorkspacePath(root, 'report.md')).toBe(path.join(fs.realpathSync.native(root), 'report.md'))
    const nested = resolveWorkspacePath(root, 'sub/dir/new.md')
    expect(nested.startsWith(fs.realpathSync.native(root))).toBe(true)
  })

  it('blocks directory junctions that point outside the workspace', () => {
    const outside = path.join(sandbox, 'outside')
    fs.mkdirSync(outside)
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret')
    const junction = path.join(root, 'escape-dir')
    try {
      fs.symlinkSync(outside, junction, 'junction')
    } catch (error) {
      // Creating links requires Developer Mode or elevation on some Windows hosts.
      expect(['EPERM', 'EACCES', 'UNKNOWN']).toContain((error as NodeJS.ErrnoException).code)
      return
    }
    expectBoundaryError(() => resolveWorkspacePath(root, 'escape-dir/secret.txt'), 'symlink_or_junction')
    expectBoundaryError(() => resolveWorkspacePath(root, 'escape-dir'), 'symlink_or_junction')
  })

  it('fails closed when links cannot be inspected', () => {
    const outside = path.join(sandbox, 'outside')
    fs.mkdirSync(outside)
    const link = path.join(root, 'dangling')
    try {
      fs.symlinkSync(path.join(outside, 'missing-target'), link)
    } catch {
      return
    }
    expectBoundaryError(() => resolveWorkspacePath(root, 'dangling'), 'symlink_or_junction')
  })
})

describe('staging workspace', () => {
  it('copies allowed inputs read-only and leaves originals untouched', () => {
    fs.writeFileSync(path.join(root, 'a.md'), '- [ ] One\n- [x] Done\n')
    fs.writeFileSync(path.join(root, 'b.md'), '- [ ] Two\n')
    const stagingParent = path.join(sandbox, 'staging')
    fs.mkdirSync(stagingParent)

    const staging = stageWorkspace({
      sourceDir: root,
      stagingParent,
      inputNames: ['a.md', 'b.md'],
      name: 'task-1'
    })
    expect(staging.root).toBe(path.join(fs.realpathSync.native(stagingParent), 'task-1'))
    expect(staging.inputs.map((input) => input.name)).toEqual(['a.md', 'b.md'])
    expect(fs.readFileSync(path.join(staging.inputsDir, 'a.md'), 'utf8')).toBe('- [ ] One\n- [x] Done\n')
    expect(staging.inputs[0].sha256).toBe(sha256File(path.join(root, 'a.md')))
    expect(verifyOriginalsUnchanged(staging)).toEqual({ ok: true, changed: [] })

    fs.writeFileSync(path.join(root, 'a.md'), 'changed')
    expect(verifyOriginalsUnchanged(staging)).toEqual({ ok: false, changed: ['a.md'] })
    cleanupStagingWorkspace(staging)
    expect(fs.existsSync(staging.root)).toBe(false)
  })

  it('refuses a staging directory inside the source directory', () => {
    fs.writeFileSync(path.join(root, 'a.md'), 'x')
    expectBoundaryError(
      () => stageWorkspace({ sourceDir: root, stagingParent: root, inputNames: ['a.md'], name: 'nested' }),
      'staging_inside_source'
    )
  })

  it('refuses traversal, nested and duplicate input names', () => {
    const stagingParent = path.join(sandbox, 'staging')
    fs.mkdirSync(stagingParent)
    fs.writeFileSync(path.join(root, 'a.md'), 'x')
    expectBoundaryError(
      () => stageWorkspace({ sourceDir: root, stagingParent, inputNames: ['../a.md'], name: 's1' }),
      'parent_traversal'
    )
    expectBoundaryError(
      () => stageWorkspace({ sourceDir: root, stagingParent, inputNames: ['sub/a.md'], name: 's2' }),
      'input_not_allowed'
    )
    expectBoundaryError(
      () => stageWorkspace({ sourceDir: root, stagingParent, inputNames: ['A.md', 'a.md'], name: 's3' }),
      'input_not_allowed'
    )
    expect(fs.readdirSync(stagingParent)).toEqual([])
  })

  it('refuses input files that are links', () => {
    const outside = path.join(sandbox, 'outside.md')
    fs.writeFileSync(outside, 'secret')
    const stagingParent = path.join(sandbox, 'staging')
    fs.mkdirSync(stagingParent)
    try {
      fs.symlinkSync(outside, path.join(root, 'linked.md'))
    } catch {
      return
    }
    expectBoundaryError(
      () => stageWorkspace({ sourceDir: root, stagingParent, inputNames: ['linked.md'], name: 's4' }),
      'symlink_or_junction'
    )
  })
})

describe('executor isolation gate', () => {
  it('requires all three isolation proofs before real input may be staged for execution', () => {
    expect(() =>
      assertExecutorSandboxed({ confinesToDirectory: true, blocksLinks: true, blocksDirectWrites: true })
    ).not.toThrow()
    expectBoundaryError(
      () => assertExecutorSandboxed({ confinesToDirectory: true, blocksLinks: false, blocksDirectWrites: true }),
      'isolation_unverified'
    )
    expectBoundaryError(
      () => assertExecutorSandboxed({ confinesToDirectory: false, blocksLinks: false, blocksDirectWrites: false }),
      'isolation_unverified'
    )
  })
})
