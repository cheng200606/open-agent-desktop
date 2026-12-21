import fs from 'node:fs'
import path from 'node:path'

import {
  OPENAGENT_PLUGIN_SUPPORTED_TRIGGERS,
  type OpenAgentPluginKind,
  type OpenAgentPluginManifest,
  type OpenAgentPluginRuntimeKind,
  type OpenAgentPluginToolDescriptor
} from '@shared/ai/openAgentPlugins'

export const PLUGIN_MANIFEST_FILENAME = 'openagent-plugin.json'

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,39}$/
const TOOL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/
const KINDS: readonly OpenAgentPluginKind[] = ['tool', 'ui', 'theme']
const RUNTIMES: readonly OpenAgentPluginRuntimeKind[] = ['js', 'cli']
const MAX_MANIFEST_BYTES = 64 * 1024
const MAX_PLUGIN_FILES = 300
const MAX_PLUGIN_BYTES = 25 * 1024 * 1024

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(value: unknown, field: string, max = 200): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`插件清单缺少字段 ${field}`)
  const trimmed = value.trim()
  if (trimmed.length > max || /[\r\n]/.test(trimmed)) throw new Error(`插件清单字段 ${field} 无效`)
  return trimmed
}

function optionalString(value: unknown, field: string, max = 500): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`插件清单字段 ${field} 必须是字符串`)
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (trimmed.length > max || /[\r\n]/.test(trimmed)) throw new Error(`插件清单字段 ${field} 无效`)
  return trimmed
}

/** Resolves a manifest-relative path while refusing absolute paths, `..` escapes and symlinks. */
export function resolvePluginFile(pluginDir: string, relative: string, label: string): string {
  if (!relative || path.isAbsolute(relative) || /^[A-Za-z]:/.test(relative)) {
    throw new Error(`${label} 必须是插件目录内的相对路径`)
  }
  const root = path.resolve(pluginDir)
  const resolved = path.resolve(root, relative)
  const relation = path.relative(root, resolved)
  if (!relation || relation.startsWith('..') || path.isAbsolute(relation)) {
    throw new Error(`${label} 越出了插件目录`)
  }
  if (!fs.existsSync(resolved)) throw new Error(`${label} 指向的文件不存在：${relative}`)
  const realRoot = fs.realpathSync(root)
  const realFile = fs.realpathSync(resolved)
  const realRelation = path.relative(realRoot, realFile)
  if (!realRelation || realRelation.startsWith('..') || path.isAbsolute(realRelation)) {
    throw new Error(`${label} 通过符号链接越出了插件目录`)
  }
  if (!fs.lstatSync(realFile).isFile()) throw new Error(`${label} 必须是普通文件：${relative}`)
  return realFile
}

function validateTools(value: unknown): OpenAgentPluginToolDescriptor[] {
  if (!Array.isArray(value)) throw new Error('工具插件必须声明 tools 数组')
  const seen = new Set<string>()
  const tools = value.map((item, index) => {
    if (!isRecord(item)) throw new Error(`tools[${index}] 必须是对象`)
    const name = requireString(item.name, `tools[${index}].name`, 50)
    if (!TOOL_NAME_PATTERN.test(name)) throw new Error(`工具名称无效：${name}`)
    if (seen.has(name)) throw new Error(`工具名称重复：${name}`)
    seen.add(name)
    const description = optionalString(item.description, `tools[${index}].description`, 300) ?? ''
    if (item.inputSchema !== undefined && !isRecord(item.inputSchema)) {
      throw new Error(`tools[${index}].inputSchema 必须是对象`)
    }
    if (item.taskCallable !== undefined && typeof item.taskCallable !== 'boolean') {
      throw new Error(`tools[${index}].taskCallable 必须是布尔值`)
    }
    if (item.readOnly !== undefined && typeof item.readOnly !== 'boolean') {
      throw new Error(`tools[${index}].readOnly 必须是布尔值`)
    }
    const taskCallable = item.taskCallable === true
    const readOnly = item.readOnly === true
    if (taskCallable && !readOnly) {
      throw new Error(`工具 ${name} 要接入任务，必须同时声明 taskCallable: true 与 readOnly: true`)
    }
    return {
      name,
      description,
      ...(isRecord(item.inputSchema) ? { inputSchema: item.inputSchema } : {}),
      ...(item.taskCallable !== undefined ? { taskCallable } : {}),
      ...(item.readOnly !== undefined ? { readOnly } : {})
    }
  })
  if (tools.length === 0) throw new Error('工具插件至少需要声明一个工具')
  return tools
}

function validateFileBlock(value: unknown, field: 'ui' | 'theme'): { title: string; file: string } {
  if (!isRecord(value)) throw new Error(`插件清单缺少 ${field} 配置`)
  const title = requireString(value.title, `${field}.title`, 80)
  const file = requireString(value.file, `${field}.file`, 200)
  if (!file.toLowerCase().endsWith('.html')) throw new Error(`${field}.file 必须是 .html 文件`)
  return { title, file }
}

/** Parses and validates a plugin manifest from its folder. Does not trust any path. */
export function loadPluginManifest(pluginDir: string): OpenAgentPluginManifest {
  const manifestPath = path.join(pluginDir, PLUGIN_MANIFEST_FILENAME)
  if (!fs.existsSync(manifestPath)) throw new Error(`缺少插件清单 ${PLUGIN_MANIFEST_FILENAME}`)
  const stat = fs.statSync(manifestPath)
  if (!stat.isFile()) throw new Error(`${PLUGIN_MANIFEST_FILENAME} 必须是普通文件`)
  if (stat.size > MAX_MANIFEST_BYTES) throw new Error('插件清单过大')
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    throw new Error(`插件清单不是有效的 JSON：${(error as Error).message}`)
  }
  if (!isRecord(parsed)) throw new Error('插件清单必须是 JSON 对象')
  if (parsed.schemaVersion !== 1) throw new Error('仅支持 schemaVersion: 1 的插件清单')
  const id = requireString(parsed.id, 'id', 40)
  if (!ID_PATTERN.test(id)) throw new Error('插件 id 只能包含小写字母、数字和连字符，长度 2–40')
  const name = requireString(parsed.name, 'name', 80)
  const version = requireString(parsed.version, 'version', 40)
  const description = optionalString(parsed.description, 'description', 500) ?? ''
  const kind = parsed.kind as OpenAgentPluginKind
  if (!KINDS.includes(kind)) throw new Error('kind 必须是 tool、ui 或 theme')

  let triggers: string[] = []
  if (parsed.triggers !== undefined) {
    if (!Array.isArray(parsed.triggers) || parsed.triggers.some((item) => typeof item !== 'string')) {
      throw new Error('triggers 必须是字符串数组')
    }
    triggers = [...new Set(parsed.triggers as string[])]
    for (const trigger of triggers) {
      if (!(OPENAGENT_PLUGIN_SUPPORTED_TRIGGERS as readonly string[]).includes(trigger)) {
        throw new Error(`不支持的工作流触发事件：${trigger}`)
      }
    }
  }

  if (kind === 'tool') {
    const runtime = parsed.runtime as OpenAgentPluginRuntimeKind
    if (!RUNTIMES.includes(runtime)) throw new Error('工具插件 runtime 必须是 js 或 cli')
    const entry = requireString(parsed.entry, 'entry', 200)
    resolvePluginFile(pluginDir, entry, 'entry')
    const tools = validateTools(parsed.tools)
    let command: string | undefined
    let args: string[] | undefined
    if (parsed.command !== undefined) {
      if (runtime !== 'cli') throw new Error('只有 cli 插件可以指定 command')
      command = requireString(parsed.command, 'command', 200)
    }
    if (parsed.args !== undefined) {
      if (runtime !== 'cli') throw new Error('只有 cli 插件可以指定 args')
      if (!Array.isArray(parsed.args) || parsed.args.some((item) => typeof item !== 'string')) {
        throw new Error('args 必须是字符串数组')
      }
      args = parsed.args as string[]
    }
    return {
      schemaVersion: 1,
      id,
      name,
      version,
      description,
      kind,
      runtime,
      entry,
      ...(command ? { command } : {}),
      ...(args ? { args } : {}),
      tools,
      ...(triggers.length > 0 ? { triggers } : {})
    }
  }

  if (kind === 'ui') {
    const ui = validateFileBlock(parsed.ui, 'ui')
    resolvePluginFile(pluginDir, ui.file, 'ui.file')
    return {
      schemaVersion: 1,
      id,
      name,
      version,
      description,
      kind,
      ui,
      ...(triggers.length > 0 ? { triggers } : {})
    }
  }

  const theme = validateFileBlock(parsed.theme, 'theme')
  resolvePluginFile(pluginDir, theme.file, 'theme.file')
  return {
    schemaVersion: 1,
    id,
    name,
    version,
    description,
    kind,
    theme,
    ...(triggers.length > 0 ? { triggers } : {})
  }
}

/** Validates a source plugin folder and copies it into the store, rejecting symlinks and oversized trees. */
export function copyPluginIntoStore(sourceDir: string, targetDir: string): void {
  const root = fs.realpathSync(sourceDir)
  let fileCount = 0
  let totalBytes = 0
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      const stat = fs.lstatSync(full)
      if (stat.isSymbolicLink()) throw new Error(`插件目录不允许包含符号链接：${entry.name}`)
      if (stat.isDirectory()) {
        walk(full)
      } else if (stat.isFile()) {
        fileCount += 1
        totalBytes += stat.size
        if (fileCount > MAX_PLUGIN_FILES) throw new Error('插件文件数量超过限制')
        if (totalBytes > MAX_PLUGIN_BYTES) throw new Error('插件目录体积超过限制')
      } else {
        throw new Error(`插件目录包含不支持的文件类型：${entry.name}`)
      }
    }
  }
  walk(root)
  fs.mkdirSync(path.dirname(targetDir), { recursive: true })
  const tempDir = `${targetDir}.${process.pid}.${Date.now()}.tmp`
  fs.cpSync(root, tempDir, { recursive: true, errorOnExist: true, force: false })
  try {
    loadPluginManifest(tempDir)
    if (fs.existsSync(targetDir)) fs.rmSync(targetDir, { recursive: true, force: true })
    fs.renameSync(tempDir, targetDir)
  } catch (error) {
    fs.rmSync(tempDir, { recursive: true, force: true })
    throw error
  }
}
