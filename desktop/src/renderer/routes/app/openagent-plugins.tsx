import { createFileRoute } from '@tanstack/react-router'

import OpenAgentPluginsPage from '@renderer/pages/plugins/OpenAgentPluginsPage'

export const Route = createFileRoute('/app/openagent-plugins')({
  component: OpenAgentPluginsPage
})