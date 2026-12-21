/**
 * Durable Hermes connection settings for the Task Workbench.
 *
 * Non-secret fields live in JSON under the Task Workbench data directory. The API key is
 * encrypted with Electron safeStorage and never returned to the renderer. The
 * CS_TASK_WORKBENCH_API_KEY environment variable can be used as a fallback/override.
 */
import fs from 'node:fs'
import path from 'node:path'

import { safeStorage } from 'electron'

import type {
  TaskWorkbenchConfigInput,
  TaskWorkbenchHermesConfig
} from '@shared/ipc/schemas/taskWorkbench'

export const TASK_WORKBENCH_API_KEY_ENV = 'CS_TASK_WORKBENCH_API_KEY'

export const DEFAULT_HERMES_SETTINGS = {
  gatewayUrl: 'http://127.0.0.1:8787/v1',
  model: 'deepseek-v4.1-flash',
  wslDistro: 'Ubuntu',
  wslWorkspaceRoot: '/opt/openagent/work',
  relayPythonPath: ''
} as const

export interface ResolvedHermesSettings {
  readonly gatewayUrl: string
  readonly model: string
  readonly wslDistro: string
  readonly wslWorkspaceRoot: string
  readonly relayPythonPath: string
  readonly apiKey: string
  readonly apiKeySource: 'saved' | 'env' | 'none'
}

interface StoredSettings {
  readonly version: 1
  readonly gatewayUrl: string
  readonly model: string
  readonly wslDistro: string
  readonly wslWorkspaceRoot: string
  readonly relayPythonPath: string
  readonly apiKeyEncrypted?: string
}

export function normalizeGatewayUrl(value: string): string {
  const trimmed = value.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('网关地址必须是有效的 http:// 或 https:// URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('网关地址仅支持 http:// 或 https://')
  }
  if (parsed.username || parsed.password) throw new Error('Gateway URLs cannot contain credentials')
  if (!parsed.hostname) throw new Error('网关地址缺少主机名')
  if (parsed.search || parsed.hash) throw new Error('网关地址不能包含查询参数或片段')
  const pathname = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.protocol}//${parsed.host}${pathname}`
}

export function normalizeWslDistro(value: string): string {
  const trimmed = value.trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(trimmed)) {
    throw new Error('WSL 发行版名称只能包含字母、数字、点、下划线和连字符')
  }
  return trimmed
}

export function normalizeWslWorkspaceRoot(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed || trimmed === '/') throw new Error('WSL 工作目录不能是根目录')
  if (!/^\/[A-Za-z0-9._/-]+$/.test(trimmed)) throw new Error('WSL 工作目录必须是 Linux 绝对路径')
  const segments = trimmed.split('/').filter(Boolean)
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    throw new Error('WSL 工作目录不能包含 . 或 .. 路径段')
  }
  if (trimmed === '/mnt' || trimmed.startsWith('/mnt/')) {
    throw new Error('WSL 工作目录不能位于 /mnt 下（隔离沙箱需要 Linux 文件系统权限）')
  }
  return trimmed
}

function normalizeModel(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) throw new Error('模型名称不能为空')
  if (/[\r\n]/.test(trimmed)) throw new Error('模型名称不能包含换行')
  return trimmed
}

function normalizeRelayPython(value: string | undefined): string {
  const trimmed = (value ?? '').trim()
  if (/[\r\n]/.test(trimmed)) throw new Error('中继 Python 路径不能包含换行')
  return trimmed
}

export class TaskWorkbenchConfigStore {
  private readonly filePath: string

  constructor(baseDir: string) {
    this.filePath = path.join(baseDir, 'settings.json')
  }

  private readStored(): StoredSettings {
    let parsed: Partial<StoredSettings> | undefined
    try {
      parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<StoredSettings>
    } catch {
      parsed = undefined
    }
    const fallback = DEFAULT_HERMES_SETTINGS
    const candidate = {
      version: 1 as const,
      gatewayUrl: typeof parsed?.gatewayUrl === 'string' ? parsed.gatewayUrl : fallback.gatewayUrl,
      model: typeof parsed?.model === 'string' ? parsed.model : fallback.model,
      wslDistro: typeof parsed?.wslDistro === 'string' ? parsed.wslDistro : fallback.wslDistro,
      wslWorkspaceRoot:
        typeof parsed?.wslWorkspaceRoot === 'string' ? parsed.wslWorkspaceRoot : fallback.wslWorkspaceRoot,
      relayPythonPath:
        typeof parsed?.relayPythonPath === 'string' ? parsed.relayPythonPath : fallback.relayPythonPath,
      ...(typeof parsed?.apiKeyEncrypted === 'string' && parsed.apiKeyEncrypted
        ? { apiKeyEncrypted: parsed.apiKeyEncrypted }
        : {})
    }
    try {
      return {
        ...candidate,
        gatewayUrl: normalizeGatewayUrl(candidate.gatewayUrl),
        wslDistro: normalizeWslDistro(candidate.wslDistro),
        wslWorkspaceRoot: normalizeWslWorkspaceRoot(candidate.wslWorkspaceRoot)
      }
    } catch {
      return { ...fallback, version: 1 }
    }
  }

  private decryptKey(encrypted: string | undefined): string {
    if (!encrypted) return ''
    try {
      return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
    } catch {
      return ''
    }
  }

  private apiKeyInfo(stored: StoredSettings): { value: string; source: 'saved' | 'env' | 'none' } {
    const envKey = process.env[TASK_WORKBENCH_API_KEY_ENV]
    if (typeof envKey === 'string' && envKey.trim()) {
      return { value: envKey.trim(), source: 'env' }
    }
    const saved = this.decryptKey(stored.apiKeyEncrypted)
    if (saved) return { value: saved, source: 'saved' }
    return { value: '', source: 'none' }
  }

  publicConfig(): TaskWorkbenchHermesConfig {
    const stored = this.readStored()
    const key = this.apiKeyInfo(stored)
    return {
      gatewayUrl: stored.gatewayUrl,
      model: stored.model,
      wslDistro: stored.wslDistro,
      wslWorkspaceRoot: stored.wslWorkspaceRoot,
      relayPythonPath: stored.relayPythonPath,
      hasApiKey: key.source !== 'none',
      apiKeySource: key.source
    }
  }

  resolve(): ResolvedHermesSettings {
    const stored = this.readStored()
    const key = this.apiKeyInfo(stored)
    return {
      gatewayUrl: stored.gatewayUrl,
      model: stored.model,
      wslDistro: stored.wslDistro,
      wslWorkspaceRoot: stored.wslWorkspaceRoot,
      relayPythonPath: stored.relayPythonPath,
      apiKey: key.value,
      apiKeySource: key.source
    }
  }

  save(input: TaskWorkbenchConfigInput): ResolvedHermesSettings {
    const current = this.readStored()
    const gatewayUrl = normalizeGatewayUrl(input.gatewayUrl)
    const model = normalizeModel(input.model)
    const wslDistro = normalizeWslDistro(input.wslDistro)
    const wslWorkspaceRoot = normalizeWslWorkspaceRoot(input.wslWorkspaceRoot)
    const relayPythonPath = normalizeRelayPython(input.relayPythonPath)

    const changedGateway = gatewayUrl !== current.gatewayUrl
    if (changedGateway && this.apiKeyInfo(current).source === 'env') {
      throw new Error('Unset CS_TASK_WORKBENCH_API_KEY before switching gateways')
    }
    let apiKeyEncrypted = changedGateway ? undefined : current.apiKeyEncrypted
    const incomingKey = input.apiKey?.trim()
    if (incomingKey) {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('系统安全存储不可用，无法保存 API Key；可改用环境变量 CS_TASK_WORKBENCH_API_KEY')
      }
      apiKeyEncrypted = safeStorage.encryptString(incomingKey).toString('base64')
    }

    const next: StoredSettings = {
      version: 1,
      gatewayUrl,
      model,
      wslDistro,
      wslWorkspaceRoot,
      relayPythonPath,
      ...(apiKeyEncrypted ? { apiKeyEncrypted } : {})
    }
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const temp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(temp, JSON.stringify(next, null, 2), 'utf8')
    fs.renameSync(temp, this.filePath)
    return this.resolve()
  }
}