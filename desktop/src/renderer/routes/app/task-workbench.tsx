import { createFileRoute } from '@tanstack/react-router'

import TaskWorkbenchPage from '@renderer/pages/taskWorkbench/TaskWorkbenchPage'

export const Route = createFileRoute('/app/task-workbench')({
  component: TaskWorkbenchPage
})
