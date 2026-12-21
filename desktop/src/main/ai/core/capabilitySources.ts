/**
 * Aggregates existing Cherry/OpenAgent capabilities into the unified OpenAgent
 * capability registry (Phase 1).
 *
 * Sources remain the existing services (MCP, Skills, Provider/Model, Computer
 * Use, Browser); this module only publishes read-only descriptors for discovery.
 * Failures in any single source are isolated so one missing service cannot break
 * the whole registry view.
 */
import { application } from '@application'
import { mcpServerService } from '@data/services/McpServerService'
import { modelService } from '@data/services/ModelService'
import { providerService } from '@data/services/ProviderService'
import { skillService } from '@main/ai/skills/SkillService'

import { getCoreCapabilities, registerCoreCapability } from './singletons'

function safe<T>(fn: () => T): T | undefined {
  try {
    return fn()
  } catch {
    return undefined
  }
}

function readPreferenceBoolean(key: string, fallback: boolean): boolean {
  try {
    const preference = application.get('PreferenceService')
    const value = preference.get(key as never)
    return typeof value === 'boolean' ? value : fallback
  } catch {
    return fallback
  }
}

function registerModels(): string[] {
  const ids: string[] = []
  const providers = safe(() => providerService.list({ enabled: true })) ?? []
  for (const provider of providers) {
    if (!provider?.id) continue
    const id = `model:${provider.id}`
    ids.push(id)
    registerCoreCapability({
      id,
      kind: 'model',
      name: provider.name || provider.id,
      source: 'cherry-provider',
      enabled: provider.isEnabled !== false,
      metadata: { providerId: provider.id }
    })
    const models = safe(() => modelService.list({ providerId: provider.id, enabled: true })) ?? []
    for (const model of models) {
      if (!model?.id) continue
      const modelKey = `model:${provider.id}:${model.id}`
      ids.push(modelKey)
      registerCoreCapability({
        id: modelKey,
        kind: 'model',
        name: model.name || model.id,
        description: model.description,
        source: 'cherry-provider',
        enabled: true,
        metadata: { providerId: provider.id, modelId: model.id }
      })
    }
  }
  return ids
}

function registerMcp(): string[] {
  const ids: string[] = []
  const servers = safe(() => mcpServerService.list({ isActive: true }).items) ?? []
  const catalog = safe(() => application.get('McpCatalogService')) as
    | { listTools?: (serverId: string) => unknown[] }
    | undefined
  for (const server of servers) {
    if (!server?.id) continue
    const serverKey = `mcp:${server.id}`
    ids.push(serverKey)
    registerCoreCapability({
      id: serverKey,
      kind: 'mcp',
      name: server.name || server.id,
      description: server.description,
      source: 'cherry-mcp',
      enabled: server.isActive !== false,
      metadata: { serverId: server.id, type: server.type }
    })
    const tools = safe(() => catalog?.listTools?.(server.id) ?? []) ?? []
    for (const tool of tools as Array<{ name?: string; description?: string }>) {
      if (!tool?.name) continue
      const toolKey = `mcp:${server.id}:${tool.name}`
      ids.push(toolKey)
      registerCoreCapability({
        id: toolKey,
        kind: 'tool',
        name: tool.name,
        description: tool.description,
        source: `mcp:${server.id}`,
        enabled: true,
        metadata: { serverId: server.id }
      })
    }
  }
  return ids
}

async function registerSkills(): Promise<string[]> {
  const ids: string[] = []
  let list: Awaited<ReturnType<typeof skillService.list>> = []
  try {
    list = await skillService.list({})
  } catch {
    list = []
  }
  for (const skill of list) {
    if (!skill?.id) continue
    const key = `skill:${skill.id}`
    ids.push(key)
    registerCoreCapability({
      id: key,
      kind: 'skill',
      name: skill.name || skill.folderName || skill.id,
      description: skill.description ?? undefined,
      version: skill.version ?? undefined,
      source: skill.source || 'cherry-skills',
      enabled: skill.isGlobalEnabled && skill.isEnabled,
      metadata: { folderName: skill.folderName, contentHash: skill.contentHash }
    })
  }
  return ids
}

function registerSystemCapabilities(): string[] {
  const ids: string[] = []
  const computerUseEnabled = readPreferenceBoolean('app.computer_use.agent_control.enabled', true)
  ids.push('computer-use:cherry')
  registerCoreCapability({
    id: 'computer-use:cherry',
    kind: 'computer-use',
    name: 'Cherry Computer Use',
    description: '桌面应用观测与受控操作（AX 树/截图，需用户授权）',
    source: 'cherry-computer-use',
    enabled: computerUseEnabled,
    metadata: { preference: 'app.computer_use.agent_control.enabled' }
  })

  const browserEnabled = readPreferenceBoolean('app.browser.agent_control.enabled', true)
  ids.push('browser:cherry')
  registerCoreCapability({
    id: 'browser:cherry',
    kind: 'tool',
    name: 'Cherry Browser Automation',
    description: '受控浏览器会话与页面元素操作（CDP/AX）',
    source: 'cherry-browser',
    enabled: browserEnabled,
    metadata: { preference: 'app.browser.agent_control.enabled' }
  })
  return ids
}

export interface SyncCapabilitySummary {
  readonly models: number
  readonly mcp: number
  readonly skills: number
  readonly system: number
  readonly total: number
}

/**
 * Rebuilds the Cherry-sourced portion of the core capability registry.
 * Plugin capabilities are managed separately by `syncPluginCapabilities`.
 */
export async function syncCherryCapabilities(): Promise<SyncCapabilitySummary> {
  const registry = getCoreCapabilities()
  // Remove previously synced Cherry-sourced descriptors only.
  for (const descriptor of registry.list()) {
    if (
      descriptor.source === 'cherry-provider' ||
      descriptor.source === 'cherry-mcp' ||
      descriptor.source === 'cherry-skills' ||
      descriptor.source === 'cherry-computer-use' ||
      descriptor.source === 'cherry-browser'
    ) {
      registry.unregister(descriptor.id)
    }
  }

  const models = registerModels()
  const mcp = registerMcp()
  const skills = await registerSkills()
  const system = registerSystemCapabilities()
  return {
    models: models.length,
    mcp: mcp.length,
    skills: skills.length,
    system: system.length,
    total: models.length + mcp.length + skills.length + system.length
  }
}
