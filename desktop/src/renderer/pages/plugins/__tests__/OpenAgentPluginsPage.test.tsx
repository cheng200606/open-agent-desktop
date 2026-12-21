import type * as TanStackReactRouter from '@tanstack/react-router'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))

vi.mock('@renderer/ipc', () => ({ ipcApi: { request } }))

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof TanStackReactRouter>()
  return {
    ...actual,
    Link: ({ children, to, ...rest }: { children: ReactNode; to: string }) => (
      <a href={to} {...rest}>
        {children}
      </a>
    )
  }
})

import PluginThemeOverlay from '@renderer/components/plugins/PluginThemeOverlay'
import {
  OPENAGENT_PLUGIN_RISK_NOTICE,
  type OpenAgentPluginsInfo,
  type OpenAgentPluginView
} from '@shared/ai/openAgentPlugins'

import OpenAgentPluginsPage from '../OpenAgentPluginsPage'

const TOOL_PLUGIN: OpenAgentPluginView = {
  id: 'todo-stats',
  name: '待办统计',
  version: '0.1.0',
  description: '统计 Markdown 待办',
  kind: 'tool',
  runtime: 'js',
  tools: [{ name: 'count_todos', description: '统计待办' }],
  triggers: ['task.completed'],
  enabled: true,
  status: 'running',
  installedAt: '2026-12-21T00:00:00.000Z'
}

function info(partial: Partial<OpenAgentPluginsInfo>): OpenAgentPluginsInfo {
  return {
    developerMode: false,
    plugins: [],
    riskNotice: OPENAGENT_PLUGIN_RISK_NOTICE,
    ...partial
  }
}

beforeEach(() => {
  request.mockReset()
})

describe('OpenAgentPluginsPage', () => {
  it('shows the fixed risk notice, keeps developer mode off by default and blocks install', async () => {
    request.mockImplementation(async (route: string) => {
      if (route === 'openagent_plugins.info')
        return info({ developerMode: false, plugins: [{ ...TOOL_PLUGIN, enabled: false, status: 'stopped' }] })
      throw new Error(`unexpected ${route}`)
    })
    render(<OpenAgentPluginsPage />)

    expect(await screen.findByTestId('plugins-page')).toBeInTheDocument()
    expect(screen.getByTestId('plugins-risk')).toHaveTextContent('没有安全沙箱')
    expect(screen.getByTestId('plugins-dev-mode')).not.toBeChecked()
    expect(screen.getByTestId('plugins-install')).toBeDisabled()
    expect(screen.getByTestId('plugins-source-dir')).toBeDisabled()
    expect(screen.getByTestId('plugins-install-hint')).toHaveTextContent('打开开发者模式')
    expect(screen.getByTestId('plugin-card-todo-stats')).toBeInTheDocument()
    expect(screen.getByTestId('plugin-toggle-todo-stats')).toBeDisabled()
  })

  it('turns developer mode on, installs from a typed path, runs a tool and shows the JSON result', async () => {
    const user = userEvent.setup()
    const devOff = info({ developerMode: false, plugins: [] })
    const devOn = info({ developerMode: true, plugins: [] })
    const installed = info({ developerMode: true, plugins: [{ ...TOOL_PLUGIN, enabled: false, status: 'stopped' }] })
    const enabled = info({ developerMode: true, plugins: [TOOL_PLUGIN] })
    request.mockImplementation(async (route: string, payload?: unknown) => {
      if (route === 'openagent_plugins.info') return devOff
      if (route === 'openagent_plugins.set_developer_mode')
        return (payload as { enabled: boolean }).enabled ? devOn : devOff
      if (route === 'openagent_plugins.install') return installed
      if (route === 'openagent_plugins.set_enabled')
        return (payload as { enabled: boolean }).enabled ? enabled : installed
      if (route === 'openagent_plugins.invoke_tool') return { ok: true, result: { open: 1, done: 0, total: 1 } }
      throw new Error(`unexpected ${route}`)
    })
    render(<OpenAgentPluginsPage />)
    await screen.findByTestId('plugins-page')

    await user.click(screen.getByTestId('plugins-dev-mode'))
    await waitFor(() => expect(screen.getByTestId('plugins-dev-mode')).toBeChecked())
    expect(request).toHaveBeenCalledWith('openagent_plugins.set_developer_mode', { enabled: true })

    fireEvent.change(screen.getByTestId('plugins-source-dir'), { target: { value: 'D:\\plugins\\todo-stats' } })
    await user.click(screen.getByTestId('plugins-install'))
    expect(request).toHaveBeenCalledWith('openagent_plugins.install', { sourceDir: 'D:\\plugins\\todo-stats' })
    expect(await screen.findByTestId('plugin-card-todo-stats')).toBeInTheDocument()

    await user.click(screen.getByTestId('plugin-toggle-todo-stats'))
    await waitFor(() => expect(screen.getByTestId('plugin-run-todo-stats-count_todos')).toBeEnabled())

    fireEvent.change(screen.getByTestId('plugin-input-todo-stats-count_todos'), {
      target: { value: '{"text":"- [ ] a"}' }
    })
    await user.click(screen.getByTestId('plugin-run-todo-stats-count_todos'))
    await waitFor(() => expect(screen.getByTestId('plugin-result-todo-stats')).toHaveTextContent('"open": 1'))
    expect(screen.getByTestId('plugin-result-todo-stats')).toHaveAttribute('data-ok', 'true')
    expect(request).toHaveBeenCalledWith('openagent_plugins.invoke_tool', {
      pluginId: 'todo-stats',
      toolName: 'count_todos',
      input: { text: '- [ ] a' }
    })
  })

  it('renders UI plugins in a sandboxed iframe without same-origin access and reports invalid JSON input', async () => {
    const user = userEvent.setup()
    const uiPlugin: OpenAgentPluginView = {
      id: 'notes-panel',
      name: '便签面板',
      version: '0.1.0',
      description: '',
      kind: 'ui',
      tools: [],
      triggers: [],
      uiTitle: '便签面板',
      enabled: true,
      status: 'running',
      installedAt: '2026-12-21T00:00:00.000Z'
    }
    request.mockImplementation(async (route: string) => {
      if (route === 'openagent_plugins.info') return info({ developerMode: true, plugins: [uiPlugin] })
      if (route === 'openagent_plugins.get_ui')
        return { pluginId: 'notes-panel', title: '便签面板', html: '<p>panel</p>' }
      throw new Error(`unexpected ${route}`)
    })
    render(<OpenAgentPluginsPage />)
    await screen.findByTestId('plugin-card-notes-panel')

    await user.click(screen.getByTestId('plugin-ui-toggle-notes-panel'))
    const frame = await screen.findByTestId('plugin-ui-frame-notes-panel')
    expect(frame.tagName).toBe('IFRAME')
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin')
    expect(frame).toHaveAttribute('srcdoc', '<p>panel</p>')
  })

  it('rejects invalid JSON before invoking a tool', async () => {
    const user = userEvent.setup()
    request.mockImplementation(async (route: string) => {
      if (route === 'openagent_plugins.info') return info({ developerMode: true, plugins: [TOOL_PLUGIN] })
      throw new Error(`unexpected ${route}`)
    })
    render(<OpenAgentPluginsPage />)
    await screen.findByTestId('plugin-card-todo-stats')
    fireEvent.change(screen.getByTestId('plugin-input-todo-stats-count_todos'), { target: { value: '{bad' } })
    await user.click(screen.getByTestId('plugin-run-todo-stats-count_todos'))
    expect(await screen.findByTestId('plugins-error')).toHaveTextContent('不是合法 JSON')
    expect(request).not.toHaveBeenCalledWith('openagent_plugins.invoke_tool', expect.anything())
  })
})

describe('PluginThemeOverlay', () => {
  it('mounts only the first enabled theme plugin in a click-through sandboxed iframe', async () => {
    const themePlugin: OpenAgentPluginView = {
      id: 'aurora-theme',
      name: '极光背景',
      version: '0.1.0',
      description: '',
      kind: 'theme',
      tools: [],
      triggers: [],
      uiTitle: '极光背景',
      enabled: true,
      status: 'running',
      installedAt: '2026-12-21T00:00:00.000Z'
    }
    request.mockImplementation(async (route: string) => {
      if (route === 'openagent_plugins.info') return info({ developerMode: true, plugins: [themePlugin] })
      if (route === 'openagent_plugins.get_ui')
        return { pluginId: 'aurora-theme', title: '极光背景', html: '<canvas></canvas>' }
      throw new Error(`unexpected ${route}`)
    })
    render(<PluginThemeOverlay />)
    const overlay = await screen.findByTestId('plugin-theme-overlay')
    expect(overlay).toHaveAttribute('data-plugin-id', 'aurora-theme')
    expect(overlay).toHaveAttribute('aria-hidden', 'true')
    expect(overlay.className).toContain('pointer-events-none')
    const frame = await screen.findByTestId('plugin-theme-frame')
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin')
  })

  it('renders nothing when developer mode is off or no theme is enabled', async () => {
    request.mockResolvedValue(info({ developerMode: false, plugins: [] }))
    const { container } = render(<PluginThemeOverlay />)
    await waitFor(() => expect(request).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })
})
