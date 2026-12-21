/**
 * Unified plugin facade for OpenAgent.
 *
 * It merges the two existing plugin backends without changing their storage:
 * - Cherry `PluginManagerService` (builtin server plugins + SQLite package installs)
 * - OpenAgent `OpenAgentPluginRuntime` (local developer mode JS/CLI/UI/theme plugins)
 *
 * Both keep their own IPC contracts and lifecycle implementations. This layer
 * provides one descriptor model, one capability projection and one lifecycle
 * event stream for the OpenAgent Core registry.
 */
import { application } from '@application'
import type { PluginDescriptorSummary } from '@cherrystudio/plugin-sdk'
import {
  emitPluginLifecycle,
  getCoreCapabilities,
  registerCoreCapability,
  unregisterCoreCapability
} from '@main/ai/core'
import type { OpenAgentPluginRuntime } from '@main/ai/plugins/pluginRuntime'
import type { OpenAgentPluginView, OpenAgentPluginsInfo } from '@shared/ai/openAgentPlugins'
import type { UnifiedPluginDescriptor, UnifiedPluginState, UnifiedPluginsSnapshot } from '@shared/ai/unifiedPlugins'

export interface CherryCatalogLike {
  readonly id: string
  readonly version: string
  readonly builtin: boolean
  readonly display?: { readonly displayName?: string; readonly shortDescription?: string }
  readonly skills?: readonly unknown[]
  readonly mcpServers?: readonly unknown[]
}

export interface CherryPluginSource {
  listPlugins(): readonly PluginDescriptorSummary[]
  listCatalog(): Promise<readonly CherryCatalogLike[]>
  installPackageDirect?: (input: { kind: 'local_dir' | 'zip' | 'url'; target: string }) => Promise<unknown>
  uninstall?: (pluginId: string, options?: { readonly cleanupOnly?: boolean }) => Promise<void>
}

export interface UnifiedPluginManagerOptions {
  readonly cherry?: CherryPluginSource | null
  readonly openAgent: OpenAgentPluginRuntime
}

function cherryState(summary: PluginDescriptorSummary): UnifiedPluginState {
  if (summary.installState === 'uninstalled') return 'uninstalled'
  const runtime = summary.runtimeState
  if (runtime === 'active') return 'enabled'
  if (runtime === 'activating') return 'loading'
  if (runtime === 'faulted') return 'faulted'
  if (summary.installState === 'installed-enabled') return 'enabled'
  return 'disabled'
}

function openAgentState(view: OpenAgentPluginView, developerMode: boolean): UnifiedPluginState {
  if (!developerMode) return 'disabled'
  if (!view.enabled) return 'disabled'
  if (view.status === 'running') return 'enabled'
  if (view.status === 'starting') return 'loading'
  if (view.status === 'crashed' || view.status === 'error') return 'faulted'
  return 'stopped'
}

function openAgentKind(view: OpenAgentPluginView): string {
  if (view.kind === 'tool') return view.runtime === 'cli' ? 'tool-cli' : 'tool-js'
  return view.kind
}

export function toCherryDescriptor(
  summary: PluginDescriptorSummary,
  catalog?: CherryCatalogLike
): UnifiedPluginDescriptor {
  const state = cherryState(summary)
  return {
    id: summary.id,
    family: 'cherry',
    name: catalog?.display?.displayName || summary.id,
    version: summary.version || '0.0.0',
    ...(catalog?.display?.shortDescription ? { description: catalog.display.shortDescription } : {}),
    kind: summary.builtin ? 'cherry-builtin' : 'cherry-package',
    state,
    builtin: summary.builtin,
    source: catalog?.display ? 'plugin-manager' : 'plugin-registry',
    tools: [],
    triggers: [],
    ...(summary.lastError ? { lastError: summary.lastError } : {})
  }
}

export function toOpenAgentDescriptor(view: OpenAgentPluginView, developerMode: boolean): UnifiedPluginDescriptor {
  return {
    id: view.id,
    family: 'openagent',
    name: view.name,
    version: view.version,
    ...(view.description ? { description: view.description } : {}),
    kind: openAgentKind(view),
    state: openAgentState(view, developerMode),
    builtin: false,
    source: 'openagent-plugins',
    tools: view.tools.map((tool) => tool.name),
    triggers: [...view.triggers],
    ...(view.lastError ? { lastError: view.lastError } : {})
  }
}

export function summarizeUnifiedPlugins(
  cherry: readonly PluginDescriptorSummary[],
  openAgent: OpenAgentPluginsInfo,
  cherryCatalog: readonly CherryCatalogLike[] = []
): UnifiedPluginsSnapshot {
  const catalogById = new Map(cherryCatalog.map((item) => [item.id, item]))
  const plugins: UnifiedPluginDescriptor[] = [
    ...cherry.map((summary) => toCherryDescriptor(summary, catalogById.get(summary.id))),
    ...openAgent.plugins.map((view) => toOpenAgentDescriptor(view, openAgent.developerMode))
  ]
  return {
    plugins,
    cherryDeveloperMode: cherry.length > 0,
    openAgentDeveloperMode: openAgent.developerMode,
    counts: {
      total: plugins.length,
      cherry: cherry.length,
      openagent: openAgent.plugins.length,
      enabled: plugins.filter((plugin) => plugin.state === 'enabled').length
    }
  }
}

export class UnifiedPluginManager {
  private readonly getCherry: () => CherryPluginSource | null
  private readonly openAgent: OpenAgentPluginRuntime

  constructor(options: UnifiedPluginManagerOptions) {
    this.getCherry = () => options.cherry ?? null
    this.openAgent = options.openAgent
  }

  async snapshot(): Promise<UnifiedPluginsSnapshot> {
    const cherrySource = this.getCherry()
    let cherry: readonly PluginDescriptorSummary[] = []
    let catalog: readonly CherryCatalogLike[] = []
    if (cherrySource) {
      try {
        cherry = cherrySource.listPlugins()
        catalog = await cherrySource.listCatalog()
      } catch {
        cherry = []
        catalog = []
      }
    }
    const openAgent = await this.openAgent.getInfo()
    return summarizeUnifiedPlugins(cherry, openAgent, catalog)
  }

  /**
   * Mirrors both plugin families into the OpenAgent Core capability registry.
   * Cherry entries use id `plugin:cherry:<id>`; OpenAgent entries keep
   * `plugin:<id>` so existing syncPluginCapabilities behavior stays compatible.
   */
  async reflectToCore(): Promise<UnifiedPluginsSnapshot> {
    const snapshot = await this.snapshot()
    const seen = new Set<string>()
    for (const plugin of snapshot.plugins) {
      const capabilityId = plugin.family === 'cherry' ? `plugin:cherry:${plugin.id}` : `plugin:${plugin.id}`
      seen.add(capabilityId)
      registerCoreCapability({
        id: capabilityId,
        kind: 'plugin',
        name: plugin.name,
        description: plugin.description,
        version: plugin.version,
        source: plugin.family === 'cherry' ? 'cherry-plugins' : 'openagent-plugins',
        enabled: plugin.state === 'enabled',
        metadata: {
          family: plugin.family,
          state: plugin.state,
          pluginKind: plugin.kind,
          tools: plugin.tools
        }
      })
    }
    for (const descriptor of getCoreCapabilities().byKind('plugin')) {
      const isCherry = descriptor.source === 'cherry-plugins'
      const isOpenAgent = descriptor.source === 'openagent-plugins' || descriptor.metadata?.family === 'openagent'
      if ((isCherry || isOpenAgent) && !seen.has(descriptor.id)) {
        unregisterCoreCapability(descriptor.id)
      }
    }
    return snapshot
  }

  async setOpenAgentEnabled(id: string, enabled: boolean): Promise<UnifiedPluginsSnapshot> {
    await this.openAgent.setEnabled(id, enabled)
    emitPluginLifecycle(enabled ? 'plugin.loaded' : 'plugin.unloaded', id, 'openagent')
    await this.reflectToCore()
    return this.snapshot()
  }

  async setOpenAgentDeveloperMode(enabled: boolean): Promise<UnifiedPluginsSnapshot> {
    await this.openAgent.setDeveloperMode(enabled)
    await this.reflectToCore()
    return this.snapshot()
  }

  async setCherryEnabled(id: string, enabled: boolean): Promise<UnifiedPluginsSnapshot> {
    const cherry = this.getCherry()
    if (!cherry) throw new Error('Cherry PluginManagerService is not available')
    const manager = application.get('PluginManagerService') as
      | { setEnabled?: (pluginId: string, enabled: boolean) => Promise<unknown> }
      | undefined
    if (!manager?.setEnabled) throw new Error('Cherry PluginManagerService.setEnabled is not available')
    await manager.setEnabled(id, enabled)
    emitPluginLifecycle(enabled ? 'plugin.loaded' : 'plugin.unloaded', id, 'cherry')
    await this.reflectToCore()
    return this.snapshot()
  }

  /**
   * Installs a plugin through the single unified entry. family='openagent'
   * installs a local folder manifest; family='cherry' delegates to the Cherry
   * package pipeline (local_dir / zip / url). The first install only stages or
   * registers the plugin; existing backends still own enablement.
   */
  async install(input: {
    readonly family: 'cherry' | 'openagent'
    readonly kind?: 'local_dir' | 'zip' | 'url'
    readonly target: string
  }): Promise<UnifiedPluginsSnapshot> {
    if (input.family === 'openagent') {
      await this.openAgent.install(input.target)
    } else {
      const cherry = this.getCherry()
      if (!cherry?.installPackageDirect)
        throw new Error('Cherry PluginManagerService.installPackageDirect is not available')
      const kind = input.kind ?? 'local_dir'
      await cherry.installPackageDirect({ kind, target: input.target })
    }
    await this.reflectToCore()
    return this.snapshot()
  }

  /**
   * Uninstalls a plugin through the single unified entry. Cherry builtin plugins
   * are rejected by the backend; OpenAgent plugins are removed from the local
   * plugin store and disabled first.
   */
  async uninstall(input: {
    readonly family: 'cherry' | 'openagent'
    readonly id: string
  }): Promise<UnifiedPluginsSnapshot> {
    if (input.family === 'openagent') {
      await this.openAgent.uninstall(input.id)
      emitPluginLifecycle('plugin.unloaded', input.id, 'openagent')
    } else {
      const cherry = this.getCherry()
      if (!cherry?.uninstall) throw new Error('Cherry PluginManagerService.uninstall is not available')
      await cherry.uninstall(input.id)
      emitPluginLifecycle('plugin.unloaded', input.id, 'cherry')
    }
    await this.reflectToCore()
    return this.snapshot()
  }
}

/**
 * Best-effort helper that reflects both plugin systems into the core registry.
 * Callers may pass a custom openAgent runtime in tests.
 */
export async function syncUnifiedPlugins(openAgent: OpenAgentPluginRuntime): Promise<UnifiedPluginsSnapshot> {
  let cherry: CherryPluginSource | null = null
  try {
    const existing = application.getExisting('PluginManagerService') as
      | {
          listPlugins?: () => unknown[]
          listCatalog?: () => Promise<unknown[]>
          installPackageDirect?: (input: { kind: 'local_dir' | 'zip' | 'url'; target: string }) => Promise<unknown>
          uninstall?: (pluginId: string, options?: { cleanupOnly?: boolean }) => Promise<void>
        }
      | undefined
    if (existing?.listPlugins && existing.listCatalog) {
      cherry = {
        listPlugins: () => existing.listPlugins!() as never,
        listCatalog: () => existing.listCatalog!() as never,
        ...(existing.installPackageDirect
          ? { installPackageDirect: (input) => existing.installPackageDirect!(input) }
          : {}),
        ...(existing.uninstall ? { uninstall: (id, opts) => existing.uninstall!(id, opts) } : {})
      }
    }
  } catch {
    cherry = null
  }
  const manager = new UnifiedPluginManager({ openAgent, cherry })
  return manager.reflectToCore()
}
