import { useCallback, useEffect, useState } from 'react'

import { ipcApi } from '@renderer/ipc'

import PluginUiFrame from './PluginUiFrame'
import { OPENAGENT_PLUGINS_CHANGED_EVENT } from './pluginsEvents'

/**
 * App-wide theme overlay.
 *
 * Only the first enabled `theme` plugin renders, inside a fixed, click-through sandboxed iframe.
 * It never wraps or modifies business DOM, approval controls or task state; disabling the plugin
 * (or turning developer mode off) removes the overlay and restores the default UI immediately.
 */
export default function PluginThemeOverlay() {
  const [themePlugin, setThemePlugin] = useState<{ id: string; title: string } | null>(null)

  const refresh = useCallback(async () => {
    try {
      const info = await ipcApi.request('openagent_plugins.info')
      if (!info.developerMode) {
        setThemePlugin(null)
        return
      }
      const active = info.plugins.find((plugin) => plugin.kind === 'theme' && plugin.enabled)
      setThemePlugin(active ? { id: active.id, title: active.uiTitle ?? active.name } : null)
    } catch {
      setThemePlugin(null)
    }
  }, [])

  useEffect(() => {
    void refresh()
    const onChange = (): void => {
      void refresh()
    }
    window.addEventListener(OPENAGENT_PLUGINS_CHANGED_EVENT, onChange)
    return () => window.removeEventListener(OPENAGENT_PLUGINS_CHANGED_EVENT, onChange)
  }, [refresh])

  // Theme plugins are decorative overlays; forward pointer coordinates so cursor-style themes
  // can draw a follow layer without receiving clicks or touching host DOM.
  useEffect(() => {
    if (!themePlugin) return
    let frameId = 0
    let latest = { x: 0, y: 0 }
    const flush = (): void => {
      frameId = 0
      const frame = document.querySelector<HTMLIFrameElement>('[data-testid="plugin-theme-frame"]')
      frame?.contentWindow?.postMessage(
        { source: 'openagent-theme-host', type: 'pointer', x: latest.x, y: latest.y },
        '*'
      )
    }
    const onPointerMove = (event: PointerEvent): void => {
      latest = { x: event.clientX, y: event.clientY }
      if (frameId) return
      frameId = window.requestAnimationFrame(flush)
    }
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    // A freshly loaded theme iframe may miss the first pointer event; answer its ready handshake.
    const onMessage = (event: MessageEvent): void => {
      const data = event.data as { source?: string; type?: string } | null
      if (!data || data.source !== 'openagent-theme-plugin' || data.type !== 'pointer-request') return
      const frame = document.querySelector<HTMLIFrameElement>('[data-testid="plugin-theme-frame"]')
      if (!frame || event.source !== frame.contentWindow) return
      frame.contentWindow?.postMessage(
        { source: 'openagent-theme-host', type: 'pointer', x: latest.x, y: latest.y },
        '*'
      )
    }
    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('message', onMessage)
      if (frameId) window.cancelAnimationFrame(frameId)
    }
  }, [themePlugin])

  if (!themePlugin) return null
  return (
    <div
      className="pointer-events-none fixed inset-0 z-50 overflow-hidden"
      data-testid="plugin-theme-overlay"
      data-plugin-id={themePlugin.id}
      aria-hidden="true">
      <PluginUiFrame
        pluginId={themePlugin.id}
        tools={[]}
        testId="plugin-theme-frame"
        minHeight={0}
        pointerEvents={false}
        fill
      />
    </div>
  )
}