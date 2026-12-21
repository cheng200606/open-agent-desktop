import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import type { SafeStorage } from 'electron'

import {
  workspaceMemorySchema,
  type WorkspaceMemory,
  type WorkspaceMemoryChange
} from '@shared/ipc/schemas/taskWorkbench'

type Codec = Pick<SafeStorage, 'encryptString' | 'decryptString' | 'isEncryptionAvailable'>

function blocked(text: string) {
  return /(?:password|passwd|secret|api[-_ ]?key|token|密码|密钥|口令)\s*[:=：]|bearer\s+\S+|-----BEGIN .*PRIVATE KEY-----|(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{8,}|https?:\/\/[^/\s]+:[^/\s]+@|[\w.+-]+@[\w.-]+\.\w+|\b1[3-9]\d{9}\b/i.test(
    text
  )
}

function normalized(text: string) {
  return text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
}

const templates = {
  'report-zh':
    '按来源和原文顺序提取 Markdown 中未完成的待办，保留重复项，排除已完成项。每行使用“来源文件名: 待办内容”格式，核对后生成 report.md。',
  'report-en':
    'Extract unchecked Markdown tasks in source order. Keep duplicates and exclude completed items. Verify each “filename: task” line before writing report.md.'
}

// Capture only a predefined recipe in memory. An intervening edit or opt-out invalidates the revision.
export function prepareReportTemplate(baseDir: string, directory: string, codec: Codec, prompt: string) {
  try {
    if (!fs.existsSync(path.join(baseDir, 'memory'))) return
    const { state } = updateWorkspaceMemory(baseDir, directory, codec)
    if (!state.enabled || !state.captureTemplates || !prompt.trim() || blocked(prompt.normalize('NFKC'))) return
    const kind = /[\u3400-\u9fff]/.test(prompt) ? 'report-zh' : 'report-en'
    if (state.notes.some((note) => note.template?.kind === kind)) return
    return saveTemplateAfterSuccess(baseDir, directory, codec, state.workspace, state.revision, kind)
  } catch {
    return undefined
  }
}

function saveTemplateAfterSuccess(
  baseDir: string,
  directory: string,
  codec: Codec,
  workspace: string,
  revision: string,
  kind: keyof typeof templates
) {
  return () => {
    try {
      updateWorkspaceMemory(
        baseDir,
        directory,
        codec,
        { workspace, revision, action: { kind: 'save', text: templates[kind] } },
        kind
      )
    } catch {
      // Memory storage failures cannot change a verified task outcome.
    }
  }
}

// The main process serializes revision checks and atomic replacements in one synchronous turn.
export function updateWorkspaceMemory(
  baseDir: string,
  sourceDir: string,
  codec: Codec,
  change?: WorkspaceMemoryChange,
  template?: keyof typeof templates
) {
  const canonical = fs.realpathSync.native(sourceDir)
  if (!fs.statSync(canonical).isDirectory() || !codec.isEncryptionAvailable()) throw new Error('Memory unavailable')
  const workspace = createHash('sha256').update(canonical).digest('hex')
  if (change && change.workspace !== workspace) throw new Error('Workspace changed')
  const dir = path.join(baseDir, 'memory')
  const file = path.join(dir, workspace + '.bin')
  const state: WorkspaceMemory = fs.existsSync(file)
    ? workspaceMemorySchema.parse(JSON.parse(codec.decryptString(fs.readFileSync(file))))
    : { workspace, revision: '', enabled: false, notes: [] }
  if (state.workspace !== workspace) throw new Error('Workspace mismatch')
  const view = () => (state.enabled ? state : { ...state, notes: [] })
  if (!change) return { state: view() }
  if (change.revision !== state.revision) return { state: view(), error: 'conflict' as const }
  const { action } = change
  if (action.kind === 'toggle') {
    state.enabled = action.enabled
    if (!action.enabled) state.captureTemplates = false
  } else if (action.kind === 'capture') {
    if (!state.enabled) return { state: view(), error: 'conflict' as const }
    state.captureTemplates = action.enabled
  } else {
    const note = state.notes.find((item) => item.id === action.id)
    if (!state.enabled || (action.id && !note)) return { state: view(), error: 'conflict' as const }
    if (action.kind === 'activate') {
      if (!note?.template) return { state: view(), error: 'conflict' as const }
      note.template.active = action.enabled
    } else if (action.kind === 'delete') {
      state.notes = state.notes.filter((item) => item.id !== action.id)
    } else {
      const text = action.text.trim()
      if (
        !text ||
        text.length > 512 ||
        blocked(text.normalize('NFKC')) ||
        (!note && state.notes.length >= 32) ||
        state.notes.some((item) => normalized(item.versions[0].text) === normalized(text))
      ) {
        return { state: view(), error: 'blocked' as const }
      }
      const version = { text, at: new Date().toISOString() }
      if (note) note.versions = [version, ...note.versions].slice(0, 5)
      else
        state.notes.unshift({
          id: randomUUID(),
          versions: [version],
          ...(template ? { template: { kind: template, active: true } } : {})
        })
    }
  }
  state.revision = randomUUID()
  fs.mkdirSync(dir, { recursive: true })
  const temp = path.join(dir, state.revision + '.tmp')
  try {
    fs.writeFileSync(temp, codec.encryptString(JSON.stringify(state)), { flag: 'wx', mode: 0o600 })
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
  }
  return { state: view() }
}
