import { createFileRoute, Outlet } from '@tanstack/react-router'

import PluginThemeOverlay from '@renderer/components/plugins/PluginThemeOverlay'
import { CherryAgentSurfaceProvider } from '@renderer/pages/agents/CherryAgentSurfaceProvider'

export const Route = createFileRoute('/app')({
  component: () => (
    <CherryAgentSurfaceProvider>
      <Outlet />
      <PluginThemeOverlay />
    </CherryAgentSurfaceProvider>
  )
})
