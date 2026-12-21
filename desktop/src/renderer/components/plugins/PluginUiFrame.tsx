import { useEffect, useRef, useState } from 'react'

import { ipcApi } from '@renderer/ipc'
import type { OpenAgentPluginToolDescriptor } from '@shared/ai/openAgentPlugins'

export interface PluginUiFrameProps {
  readonly pluginId: string
  /** Declared tools of this plugin; only these names can be invoked through the bridge. */
  readonly tools: readonly OpenAgentPluginToolDescriptor[]
  readonly testId: string
  readonly minHeight?: number
  readonly pointerEvents?: boolean
  /** Stretch to fill the parent box (used by the full-viewport theme overlay). */
  readonly fill?: boolean
}

/**
 * Sandboxed plugin HTML frame.
 *
 * - `sandbox="allow-scripts"` without `allow-same-origin` gives the frame an opaque origin, so
 *   it cannot touch app DOM, storage or IPC.
 * - The tiny postMessage bridge only answers `ping` and `invoke-tool` for tools declared by this
 *   same plugin (and main-process validation applies again).
 */
export default function PluginUiFrame({
  pluginId,
  tools,
  testId,
  minHeight = 220,
  pointerEvents = true,
  fill = false
}: PluginUiFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const [html, setHtml] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const toolsRef = useRef(tools)
  toolsRef.current = tools

  useEffect(() => {
    let cancelled = false
    setHtml(null)
    setError(null)
    ipcApi
      .request('openagent_plugins.get_ui', { pluginId })
      .then((bundle) => {
        if (!cancelled) setHtml(bundle.html)
      })
      .catch((loadError: unknown) => {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : String(loadError))
      })
    return () => {
      cancelled = true
    }
  }, [pluginId])

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const frameWindow = iframeRef.current?.contentWindow
      if (!frameWindow || event.source !== frameWindow) return
      const data = event.data as
        | { source?: string; type?: string; requestId?: string; method?: string; params?: Record<string, unknown> }
        | null
        | undefined
      if (!data || data.source !== 'openagent-plugin-ui' || data.type !== 'bridge-call') return
      const requestId = typeof data.requestId === 'string' ? data.requestId : ''
      if (!requestId) return
      const reply = (payload: { ok: boolean; result?: unknown; error?: string }): void => {
        frameWindow.postMessage(
          { source: 'openagent-host', type: 'bridge-response', requestId, ...payload },
          '*'
        )
      }
      if (data.method === 'ping') {
        reply({ ok: true, result: { pluginId, timestamp: new Date().toISOString() } })
        return
      }
      if (data.method === 'invoke-tool') {
        const name = typeof data.params?.name === 'string' ? data.params.name : ''
        const input = data.params?.input
        if (!name || !toolsRef.current.some((tool) => tool.name === name)) {
          reply({ ok: false, error: `插件未声明工具：${name || '(空)'}` })
          return
        }
        ipcApi
          .request('openagent_plugins.invoke_tool', { pluginId, toolName: name, input })
          .then((result) => reply(result))
          .catch((invokeError: unknown) =>
            reply({ ok: false, error: invokeError instanceof Error ? invokeError.message : String(invokeError) })
          )
        return
      }
      reply({ ok: false, error: `不支持的桥接方法：${String(data.method ?? '')}` })
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [pluginId])

  if (error) {
    return (
      <p className="text-xs text-destructive" data-testid={`${testId}-error`}>
        加载面板失败：{error}
      </p>
    )
  }
  if (html === null) {
    return (
      <p className="text-xs text-muted-foreground" data-testid={`${testId}-loading`}>
        正在加载插件面板…
      </p>
    )
  }
  return (
    <iframe
      ref={iframeRef}
      title={`插件面板 ${pluginId}`}
      data-testid={testId}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={html}
      className={`w-full rounded-md border border-border bg-transparent ${pointerEvents ? '' : 'pointer-events-none'} ${fill ? 'h-full border-0' : ''}`}
      style={fill ? { height: '100%' } : { minHeight, height: minHeight }}
    />
  )
}