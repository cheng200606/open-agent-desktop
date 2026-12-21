import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it } from 'vitest'

import type { WorkspaceMemory, WorkspaceMemoryChange } from '@shared/ipc/schemas/taskWorkbench'

import { updateWorkspaceMemory, prepareReportTemplate } from '../workspaceMemory'

let base: string
const codec = {
  encryptString: (s: string) => Buffer.from(s),
  decryptString: (b: Buffer) => b.toString(),
  isEncryptionAvailable: () => true
}
beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-memory-'))
  for (const name of ['a', 'b']) fs.mkdirSync(path.join(base, name))
})
afterEach(() => fs.rmSync(base, { force: true, recursive: true }))

function read(dir = 'a', change?: WorkspaceMemoryChange) {
  return updateWorkspaceMemory(base, path.join(base, dir), codec, change)
}
function apply(state: WorkspaceMemory, action: WorkspaceMemoryChange['action'], dir = 'a') {
  return read(dir, { workspace: state.workspace, revision: state.revision, action })
}
function enable(dir = 'a') {
  return apply(read(dir).state, { kind: 'toggle', enabled: true }, dir).state
}
it('stores only an opted-in generic recipe and respects revocation, edits and deactivation', () => {
  const prepare = (prompt = '客户张三项目') => prepareReportTemplate(base, path.join(base, 'a'), codec, prompt)
  const initial = enable()
  expect(prepare()).toBeUndefined()
  const opted = apply(initial, { kind: 'capture', enabled: true }).state
  expect(prepare('token=secret1234')).toBeUndefined()
  const pending = prepare()
  const off = apply(opted, { kind: 'capture', enabled: false }).state
  pending?.()
  expect(read().state.notes).toEqual([])
  apply(off, { kind: 'capture', enabled: true })
  prepare()?.()
  const state = read().state
  expect(state.notes).toHaveLength(1)
  expect(JSON.stringify(state)).not.toContain('客户张三项目')
  const note = state.notes[0]
  expect(note.template?.active).toBe(true)
  expect(note.versions[0].text).toContain('report.md')
  const edited = apply(state, { kind: 'save', id: note.id, text: '自定义模板' }).state
  expect(edited.notes[0].versions).toHaveLength(2)
  apply(edited, { kind: 'activate', id: note.id, enabled: false })
  expect(prepare()).toBeUndefined()
  expect(read().state.notes[0].template?.active).toBe(false)
})

it('separates projects after reload and rejects a retargeted edit', () => {
  const a = enable()
  const b = enable('b')
  apply(a, { kind: 'save', text: 'marker A' })
  apply(b, { kind: 'save', text: 'marker B' }, 'b')
  expect(read().state.notes.map((n) => n.versions[0].text)).toEqual(['marker A'])
  expect(read('b').state.notes.map((n) => n.versions[0].text)).toEqual(['marker B'])
  expect(() => apply(a, { kind: 'save', text: 'wrong' }, 'b')).toThrow()
})

it('prevents stale resurrection after delete and hides notes on disable', () => {
  const saved = apply(enable(), { kind: 'save', text: 'first' }).state
  const id = saved.notes[0].id
  const next = apply(saved, { kind: 'save', id, text: 'second' }).state
  expect(next.notes[0].versions.map((v) => v.text)).toEqual(['second', 'first'])
  const off = apply(next, { kind: 'toggle', enabled: false }).state
  expect(off.notes).toEqual([])
  expect(apply(off, { kind: 'save', text: 'third' }).error).toBe('conflict')
  const on = enable()
  expect(on.notes).toEqual(next.notes)
  apply(on, { kind: 'delete', id })
  expect(apply(on, { kind: 'save', id, text: 'late' }).error).toBe('conflict')
  expect(read().state.notes).toEqual([])
})

it('rejects credentials, duplicates and overflow without persisting them', () => {
  let state = enable()
  for (const text of ['token=secret1234', 'sk-1234567890', '密码：123', 'name@example.org']) {
    expect(apply(state, { kind: 'save', text }).error).toBe('blocked')
  }
  state = apply(state, { kind: 'save', text: 'First entry' }).state
  expect(apply(state, { kind: 'save', text: ' FIRST    ENTRY ' }).error).toBe('blocked')
  for (let n = 1; n < 32; n++) state = apply(state, { kind: 'save', text: 'note ' + n }).state
  expect(apply(state, { kind: 'save', text: 'overflow' }).error).toBe('blocked')
  expect(read().state.notes).toHaveLength(32)
})
