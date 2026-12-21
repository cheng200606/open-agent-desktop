import { useCallback, useEffect, useState } from 'react'

import { Link } from '@tanstack/react-router'

import PluginUiFrame from '@renderer/components/plugins/PluginUiFrame'
import {
  notifyOpenAgentPluginsChanged,
  OPENAGENT_PLUGIN_PANEL_OPEN_EVENT
} from '@renderer/components/plugins/pluginsEvents'
import { ipcApi } from '@renderer/ipc'
import { syncOpenAgentPluginSidebarShortcuts } from '@renderer/services/openAgentPluginSidebar'
import {
  OPENAGENT_PLUGIN_RISK_NOTICE,
  type OpenAgentPluginKind,
  type OpenAgentPluginStatus,
  type OpenAgentPluginToolResult,
  type OpenAgentPluginView,
  type OpenAgentPluginsInfo
} from '@shared/ai/openAgentPlugins'

const KIND_LABEL: Record<OpenAgentPluginKind, string> = {
  tool: '工具',
  ui: '界面',
  theme: '主题'
}

const STATUS_LABEL: Record<OpenAgentPluginStatus, string> = {
  stopped: '已停用',
  starting: '启动中',
  running: '运行中',
  crashed: '已崩溃',
  error: '错误'
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return String(error)
}

function resultText(result: OpenAgentPluginToolResult): string {
  return JSON.stringify(result, null, 2)
}

/**
 * OpenAgent local developer plugins page.
 *
 * Lifecycle and execution remain in the main process (`OpenAgentPluginRuntime`); this page only
 * shows risk notice, installs/uninstalls, toggles, tool test inputs, logs and sandboxed UI.
 */
export default function OpenAgentPluginsPage() {
  const [info, setInfo] = useState<OpenAgentPluginsInfo | null>(null)
  const [sourceDir, setSourceDir] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [logs, setLogs] = useState<Record<string, string[]>>({})
  const [openLogs, setOpenLogs] = useState<Record<string, boolean>>({})
  const [toolInputs, setToolInputs] = useState<Record<string, string>>({})
  const [toolResults, setToolResults] = useState<Record<string, OpenAgentPluginToolResult>>({})
  const [uiOpen, setUiOpen] = useState<Record<string, boolean>>({})
  const [requestedPanel, setRequestedPanel] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null
    return new URLSearchParams(window.location.search).get('panel')
  })

  const applyInfo = useCallback((next: OpenAgentPluginsInfo) => {
    setInfo(next)
    notifyOpenAgentPluginsChanged()
    void syncOpenAgentPluginSidebarShortcuts(next.plugins).catch(() => {
      // Sidebar shortcuts are a convenience; preference failures must not break plugin controls.
    })
  }, [])

  const runAction = useCallback(async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (actionError) {
      setError(errorMessage(actionError))
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    void runAction(async () => {
      applyInfo(await ipcApi.request('openagent_plugins.info'))
    })
  }, [applyInfo, runAction])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const handler = (event: Event): void => {
      const pluginId = (event as CustomEvent<{ pluginId?: string }>).detail?.pluginId
      if (pluginId) setRequestedPanel(pluginId)
    }
    window.addEventListener(OPENAGENT_PLUGIN_PANEL_OPEN_EVENT, handler)
    return () => window.removeEventListener(OPENAGENT_PLUGIN_PANEL_OPEN_EVENT, handler)
  }, [])

  useEffect(() => {
    if (!requestedPanel || !info) return
    if (!info.plugins.some((plugin) => plugin.id === requestedPanel && plugin.kind === 'ui')) return
    setUiOpen((prev) => (prev[requestedPanel] ? prev : { ...prev, [requestedPanel]: true }))
    const timer = window.setTimeout(() => {
      document.querySelector(`[data-testid="plugin-card-${requestedPanel}"]`)?.scrollIntoView({ block: 'start' })
    }, 0)
    return () => window.clearTimeout(timer)
  }, [info, requestedPanel])

  const developerMode = info?.developerMode === true
  const plugins = info?.plugins ?? []

  const handleToggleDeveloperMode = (enabled: boolean): void => {
    void runAction(async () => {
      const next = await ipcApi.request('openagent_plugins.set_developer_mode', { enabled })
      applyInfo(next)
      setStatusMessage(
        enabled ? '开发者模式已打开：现在可以安装并启用本地插件。' : '开发者模式已关闭：全部插件已停用并停止进程。'
      )
    })
  }

  const handlePickDirectory = (): void => {
    void runAction(async () => {
      const picked = await ipcApi.request('openagent_plugins.pick_directory')
      if (picked.path) setSourceDir(picked.path)
    })
  }

  const handleInstall = (): void => {
    void runAction(async () => {
      const next = await ipcApi.request('openagent_plugins.install', { sourceDir: sourceDir.trim() })
      applyInfo(next)
      setStatusMessage('插件已安装，默认保持停用；确认内容后再手动启用。')
      setSourceDir('')
    })
  }

  const handleSetEnabled = (plugin: OpenAgentPluginView, enabled: boolean): void => {
    void runAction(async () => {
      const next = await ipcApi.request('openagent_plugins.set_enabled', { id: plugin.id, enabled })
      applyInfo(next)
      setStatusMessage(enabled ? `已启用 ${plugin.name}。` : `已停用 ${plugin.name}。`)
      if (!enabled) {
        setUiOpen((prev) => ({ ...prev, [plugin.id]: false }))
      }
    })
  }

  const handleUninstall = (plugin: OpenAgentPluginView): void => {
    void runAction(async () => {
      const next = await ipcApi.request('openagent_plugins.uninstall', { id: plugin.id })
      applyInfo(next)
      setStatusMessage(`已卸载 ${plugin.name}。`)
      setUiOpen((prev) => ({ ...prev, [plugin.id]: false }))
    })
  }

  const handleLoadLogs = (plugin: OpenAgentPluginView): void => {
    void runAction(async () => {
      const bundle = await ipcApi.request('openagent_plugins.logs', { id: plugin.id })
      setLogs((prev) => ({ ...prev, [plugin.id]: [...bundle.lines] }))
      setOpenLogs((prev) => ({ ...prev, [plugin.id]: !prev[plugin.id] }))
    })
  }

  const handleRunTool = (plugin: OpenAgentPluginView, toolName: string): void => {
    const key = `${plugin.id}:${toolName}`
    void runAction(async () => {
      const raw = (toolInputs[key] ?? '{}').trim() || '{}'
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        throw new Error(`工具 ${toolName} 的输入不是合法 JSON`)
      }
      const result = await ipcApi.request('openagent_plugins.invoke_tool', {
        pluginId: plugin.id,
        toolName,
        input: parsed
      })
      setToolResults((prev) => ({ ...prev, [plugin.id]: result }))
    })
  }

  return (
    <div
      className="mx-auto flex h-full w-full max-w-4xl flex-col gap-4 overflow-auto bg-background p-4"
      data-testid="plugins-page">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-lg font-semibold text-foreground">OpenAgent 本地插件</h1>
          <Link
            to="/app/task-workbench"
            className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
            data-testid="plugins-back-link">
            ← 返回任务工作台
          </Link>
        </div>
        <p className="text-sm text-muted-foreground">
          本地开发者插件：工具插件由主进程宿主，界面与主题插件运行在无同源权限的沙箱 iframe 中。
        </p>
      </header>

      <section
        className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-foreground"
        data-testid="plugins-risk"
        role="alert">
        <span className="font-medium">风险提示：</span>
        {info?.riskNotice ?? OPENAGENT_PLUGIN_RISK_NOTICE}
      </section>

      <section className="flex flex-col gap-2 rounded-md border border-border p-3">
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            data-testid="plugins-dev-mode"
            checked={developerMode}
            disabled={busy || !info}
            onChange={(event) => handleToggleDeveloperMode(event.target.checked)}
          />
          <span className="font-medium">开发者模式</span>
          <span className="text-xs text-muted-foreground">
            {developerMode ? '已打开（插件可运行本地代码）' : '默认关闭（不加载任何第三方插件）'}
          </span>
        </label>
        <p className="text-xs text-muted-foreground">
          关闭开发者模式会立即停止全部插件进程并清空启用状态；需要重新启用时需再次手动打开。
        </p>

        <div className="mt-2 flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="plugins-source-dir">
            本地插件文件夹路径
          </label>
          <input
            id="plugins-source-dir"
            data-testid="plugins-source-dir"
            className="min-w-0 flex-1 rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground"
            placeholder="本地插件文件夹绝对路径（包含 openagent-plugin.json）"
            value={sourceDir}
            onChange={(event) => setSourceDir(event.target.value)}
            disabled={busy || !developerMode}
          />
          <button
            type="button"
            data-testid="plugins-pick-dir"
            className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground disabled:opacity-50"
            disabled={busy || !developerMode}
            onClick={handlePickDirectory}>
            选择文件夹
          </button>
          <button
            type="button"
            data-testid="plugins-install"
            className="rounded-md border border-border bg-foreground px-3 py-1.5 text-sm text-background disabled:opacity-50"
            disabled={busy || !developerMode || !sourceDir.trim()}
            onClick={handleInstall}>
            安装插件
          </button>
        </div>
        {!developerMode ? (
          <p className="text-xs text-muted-foreground" data-testid="plugins-install-hint">
            打开开发者模式后，才能安装或启用本地插件。
          </p>
        ) : null}
      </section>

      {error ? (
        <div
          className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          data-testid="plugins-error"
          role="alert">
          {error}
        </div>
      ) : null}
      {statusMessage && !error ? (
        <div className="text-xs text-muted-foreground" data-testid="plugins-status">
          {statusMessage}
        </div>
      ) : null}

      <section className="flex flex-col gap-3" aria-label="已安装插件" data-testid="plugins-list">
        {plugins.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="plugins-empty">
            还没有安装任何插件。示例插件位于项目根目录的 plugins/samples/ 下。
          </p>
        ) : null}
        {plugins.map((plugin) => {
          const result = toolResults[plugin.id]
          const pluginLogs = logs[plugin.id] ?? []
          const isUi = plugin.kind === 'ui'
          const isTheme = plugin.kind === 'theme'
          return (
            <article
              key={plugin.id}
              className="flex flex-col gap-2 rounded-md border border-border p-3"
              data-testid={`plugin-card-${plugin.id}`}
              data-status={plugin.status}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-sm font-medium text-foreground">
                    {plugin.name}{' '}
                    <span className="font-normal text-muted-foreground">v{plugin.version}</span>
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    {plugin.id} · {KIND_LABEL[plugin.kind]}
                    {plugin.runtime ? ` · ${plugin.runtime}` : ''} ·{' '}
                    <span data-testid={`plugin-status-${plugin.id}`}>
                      {plugin.enabled && plugin.status === 'stopped' ? '已启用' : STATUS_LABEL[plugin.status]}
                    </span>
                  </p>
                  {plugin.description ? (
                    <p className="mt-1 text-xs text-muted-foreground">{plugin.description}</p>
                  ) : null}
                  {plugin.lastError ? (
                    <p className="mt-1 text-xs text-destructive" data-testid={`plugin-error-${plugin.id}`}>
                      {plugin.lastError}
                    </p>
                  ) : null}
                  {plugin.triggers.length > 0 ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      工作流事件：{plugin.triggers.join('、')}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid={`plugin-toggle-${plugin.id}`}
                    className="rounded-md border border-border px-2.5 py-1 text-xs text-foreground disabled:opacity-50"
                    disabled={busy || (!developerMode && !plugin.enabled)}
                    onClick={() => handleSetEnabled(plugin, !plugin.enabled)}>
                    {plugin.enabled ? '停用' : '启用'}
                  </button>
                  <button
                    type="button"
                    data-testid={`plugin-logs-${plugin.id}`}
                    className="rounded-md border border-border px-2.5 py-1 text-xs text-foreground disabled:opacity-50"
                    disabled={busy}
                    onClick={() => handleLoadLogs(plugin)}>
                    {openLogs[plugin.id] ? '收起日志' : '查看日志'}
                  </button>
                  <button
                    type="button"
                    data-testid={`plugin-uninstall-${plugin.id}`}
                    className="rounded-md border border-border px-2.5 py-1 text-xs text-destructive disabled:opacity-50"
                    disabled={busy}
                    onClick={() => handleUninstall(plugin)}>
                    卸载
                  </button>
                </div>
              </div>

              {plugin.tools.length > 0 ? (
                <div className="flex flex-col gap-2 border-t border-border pt-2">
                  {plugin.tools.map((tool) => {
                    const key = `${plugin.id}:${tool.name}`
                    return (
                      <div key={tool.name} className="flex flex-col gap-1">
                        <div className="text-xs text-foreground">
                          <span className="font-medium">{tool.name}</span>
                          {tool.description ? (
                            <span className="text-muted-foreground"> — {tool.description}</span>
                          ) : null}
                        </div>
                        <textarea
                          data-testid={`plugin-input-${plugin.id}-${tool.name}`}
                          aria-label={`${tool.name} JSON 输入`}
                          className="min-h-16 w-full rounded-md border border-border bg-background p-2 font-mono text-xs text-foreground"
                          placeholder='{"text":"- [ ] 待办"}'
                          value={toolInputs[key] ?? '{}'}
                          onChange={(event) =>
                            setToolInputs((prev) => ({ ...prev, [key]: event.target.value }))
                          }
                          disabled={busy || !plugin.enabled}
                        />
                        <div>
                          <button
                            type="button"
                            data-testid={`plugin-run-${plugin.id}-${tool.name}`}
                            className="rounded-md border border-border bg-foreground px-2.5 py-1 text-xs text-background disabled:opacity-50"
                            disabled={busy || !plugin.enabled || plugin.status !== 'running'}
                            onClick={() => handleRunTool(plugin, tool.name)}>
                            运行工具
                          </button>
                        </div>
                      </div>
                    )
                  })}
                  {result ? (
                    <pre
                      className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2 font-mono text-xs text-foreground"
                      data-testid={`plugin-result-${plugin.id}`}
                      data-ok={result.ok ? 'true' : 'false'}>
                      {resultText(result)}
                    </pre>
                  ) : null}
                </div>
              ) : null}

              {isUi && plugin.enabled ? (
                <div className="flex flex-col gap-2 border-t border-border pt-2">
                  <div>
                    <button
                      type="button"
                      data-testid={`plugin-ui-toggle-${plugin.id}`}
                      className="rounded-md border border-border px-2.5 py-1 text-xs text-foreground"
                      onClick={() => setUiOpen((prev) => ({ ...prev, [plugin.id]: !prev[plugin.id] }))}>
                      {uiOpen[plugin.id] ? '隐藏面板' : `显示面板：${plugin.uiTitle ?? plugin.name}`}
                    </button>
                  </div>
                  {uiOpen[plugin.id] ? (
                    <PluginUiFrame pluginId={plugin.id} tools={plugin.tools} testId={`plugin-ui-frame-${plugin.id}`} />
                  ) : null}
                </div>
              ) : null}

              {isTheme && plugin.enabled ? (
                <div className="flex flex-col gap-2 border-t border-border pt-2">
                  <p className="text-xs text-muted-foreground">
                    主题插件已启用：全屏点击穿透的沙箱 iframe 叠加显示，停用后立即恢复默认界面。
                  </p>
                  <div>
                    <button
                      type="button"
                      data-testid={`plugin-theme-toggle-${plugin.id}`}
                      className="rounded-md border border-border px-2.5 py-1 text-xs text-foreground"
                      onClick={() => setUiOpen((prev) => ({ ...prev, [plugin.id]: !prev[plugin.id] }))}>
                      {uiOpen[plugin.id] ? '隐藏预览' : `预览主题：${plugin.uiTitle ?? plugin.name}`}
                    </button>
                  </div>
                  {uiOpen[plugin.id] ? (
                    <PluginUiFrame
                      pluginId={plugin.id}
                      tools={[]}
                      testId={`plugin-theme-frame-${plugin.id}`}
                      minHeight={180}
                    />
                  ) : null}
                </div>
              ) : null}

              {openLogs[plugin.id] ? (
                <pre
                  className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2 font-mono text-[11px] text-muted-foreground"
                  data-testid={`plugin-log-lines-${plugin.id}`}>
                  {pluginLogs.length > 0 ? pluginLogs.join('\n') : '（暂无日志）'}
                </pre>
              ) : null}
            </article>
          )
        })}
      </section>
    </div>
  )
}