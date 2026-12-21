import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { cleanupOrphanedSandboxes, cleanupSandboxWorkDir, prepareSandboxWorkDir, readSandboxFile, windowsPathToWsl, wslExec } from '../wslHermesSandbox'

const distro = 'Ubuntu'
const enabled = process.env.RUN_WSL_SANDBOX_TESTS === '1' && process.platform === 'win32'

async function run(...args: string[]): Promise<string> {
  const result = await wslExec({ distro, args })
  expect(result.code, result.stderr).toBe(0)
  return result.stdout
}

describe.skipIf(!enabled)('WSL task boundaries with synthetic files', () => {
  let root: string
  let fixture: string
  let inputs: string
  let tag: string
  let workDir: string
  const profileDir = 'test-profile-a'

  beforeEach(async () => {
    root = '/opt/openagent/work/.regression-' + randomUUID()
    fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-inputs-'))
    inputs = path.join(fixture, 'inputs')
    fs.mkdirSync(inputs)
    fs.writeFileSync(path.join(inputs, 'a.md'), '- [ ] 提交报告')
    tag = 'task-' + randomUUID().slice(0, 8) + randomUUID().slice(0, 8)
    const prepared = await prepareSandboxWorkDir({
      wslDistro: distro,
      wslWorkspaceRoot: root,
      windowsInputsDir: inputs,
      tag,
      profileDir,
      hermesConfigJson: '{}'
    })
    workDir = prepared.workDir
  }, 30_000)

  afterEach(async () => {
    if (/^\/opt\/openagent\/work\/\.regression-[0-9a-f-]{36}$/.test(root)) {
      await run('/bin/rm', '-rf', '--', root)
    }
    if (path.dirname(fixture) === os.tmpdir()) fs.rmSync(fixture, { recursive: true, force: true })
  })

  function readDraft() {
    return readSandboxFile({ wslDistro: distro, workDir, fileName: 'report.md' })
  }

  it('refuses an output link to a file outside the task', async () => {
    await run('/usr/bin/touch', root + '/sentinel')
    await run('/bin/ln', '-s', root + '/sentinel', workDir + '/report.md')
    await expect(readDraft()).rejects.toThrow()
  }, 20_000)

  it('rejects oversized output instead of silently returning a partial draft', async () => {
    await run('/usr/bin/truncate', '-s', '4000001', workDir + '/report.md')
    await expect(readDraft()).rejects.toThrow()
  }, 20_000)

  it('distinguishes an absent draft from a valid multibyte report', async () => {
    expect(await readDraft()).toBeNull()
    const expected = '本周计划😀'.repeat(30_000) + '\r\n下一项\n'
    fs.writeFileSync(path.join(inputs, 'report.md'), expected)
    await run('/bin/cp', windowsPathToWsl(path.join(inputs, 'report.md')), workDir + '/report.md')
    const draft = await readDraft()
    expect(draft?.length).toBe(expected.length)
    expect(draft).toBe(expected)
  }, 20_000)

  it('only reclaims owned task roots from the current application profile', async () => {
    const sibling = root + '/task-0000000000000000'
    await run('/bin/mkdir', sibling, root + '/task-personal', root + '/.isolation-probe-notes')
    await cleanupOrphanedSandboxes({ wslDistro: distro, wslWorkspaceRoot: root, profileDir: 'test-profile-b' })
    await run('/usr/bin/test', '-d', workDir)
    await cleanupOrphanedSandboxes({ wslDistro: distro, wslWorkspaceRoot: root, profileDir })
    const names = (await run('/bin/ls', '-A', root)).trim().split(/\r?\n/)
    expect(names).toContain('task-personal')
    expect(names).toContain('.isolation-probe-notes')
    expect(names).toContain('task-0000000000000000')
    expect(names).not.toContain(tag)
  }, 30_000)

  it('refuses mismatched cleanup requests without deleting user files', async () => {
    const unrelated = root + '/personal'
    await run('/bin/mkdir', unrelated)
    await expect(cleanupSandboxWorkDir(distro, unrelated, tag, profileDir)).rejects.toThrow()
    await run('/usr/bin/test', '-d', unrelated)
  }, 20_000)
})
