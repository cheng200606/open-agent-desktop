/** Window event used to keep the global theme overlay in sync with plugin page actions. */
export const OPENAGENT_PLUGINS_CHANGED_EVENT = 'openagent-plugins-changed'

export function notifyOpenAgentPluginsChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(OPENAGENT_PLUGINS_CHANGED_EVENT))
  }
}

/** Window event asking the plugins page to reveal a UI plugin panel. */
export const OPENAGENT_PLUGIN_PANEL_OPEN_EVENT = 'openagent-plugin-panel-open'

export function requestOpenAgentPluginPanel(pluginId: string): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<{ pluginId: string }>(OPENAGENT_PLUGIN_PANEL_OPEN_EVENT, { detail: { pluginId } })
    )
  }
}

export const OPENAGENT_PLUGINS_ROUTE = '/app/openagent-plugins'

export function openAgentPluginPanelUrl(pluginId: string): string {
  return `${OPENAGENT_PLUGINS_ROUTE}?panel=${encodeURIComponent(pluginId)}`
}