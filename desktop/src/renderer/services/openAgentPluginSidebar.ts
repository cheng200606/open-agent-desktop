import type { OpenAgentPluginView } from '@shared/ai/openAgentPlugins'

/**
 * Keeps sidebar shortcuts for enabled UI plugins in sync with the plugin runtime.
 * Management lives in the main process, so this renderer-side helper is best-effort:
 * a preference failure must never block plugin toggling.
 */
export async function syncOpenAgentPluginSidebarShortcuts(plugins: readonly OpenAgentPluginView[]): Promise<void> {
  const [{ sidebarShortcutService }, { createSidebarShortcutTarget, SIDEBAR_SHORTCUT_PROVIDER_IDS }] = await Promise.all([
    import('@renderer/services/SidebarShortcutService'),
    import('@renderer/utils/sidebar')
  ])
  for (const plugin of plugins) {
    if (plugin.kind !== 'ui') continue
    const target = createSidebarShortcutTarget(SIDEBAR_SHORTCUT_PROVIDER_IDS.OPENAGENT_PLUGIN, plugin.id)
    await sidebarShortcutService.setPinned(target, plugin.enabled, plugin.uiTitle || plugin.name)
  }
}