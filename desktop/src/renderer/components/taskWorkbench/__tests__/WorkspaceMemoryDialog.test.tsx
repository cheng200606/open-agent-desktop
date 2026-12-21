import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { TaskWorkbenchPanel } from '../TaskWorkbenchPanel'
import { WorkspaceMemoryDialog } from '../WorkspaceMemoryDialog'

const request = vi.hoisted(() => vi.fn())
vi.mock('@renderer/ipc', () => ({ ipcApi: { request } }))

it('loads only on demand and requires a save action before sending edits to local storage', async () => {
  const state = { workspace: 'workspace', revision: '1', enabled: true, notes: [] }
  request.mockResolvedValue({ state })
  render(<WorkspaceMemoryDialog directory="project" />)
  expect(request).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button'))
  const field = await screen.findByRole('textbox')
  fireEvent.change(field, { target: { value: 'manual note' } })
  expect(request).toHaveBeenCalledTimes(1)
  expect(request).toHaveBeenCalledWith('task_workbench.memory', { path: 'project', change: undefined })
  fireEvent.click(screen.getByRole('button', { name: /save|保存/i }))
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith('task_workbench.memory', {
      path: 'project',
      change: { workspace: 'workspace', revision: '1', action: { kind: 'save', text: 'manual note', id: undefined } }
    })
  )
})

it('inserts a template only on request and preserves the unsent draft', async () => {
  const state = {
    workspace: 'project',
    revision: '2',
    enabled: true,
    notes: [
      {
        id: 'template',
        versions: [{ text: 'generic report', at: new Date().toISOString() }],
        template: { kind: 'report-en', active: true }
      }
    ]
  }
  request.mockResolvedValue({ state })
  const insertTemplateRef: { current: ((text: string) => void) | null } = { current: null }
  const submit = vi.fn()
  render(<WorkspaceMemoryDialog directory="project" onInsert={(text) => insertTemplateRef.current?.(text)} />)
  const open = screen.getByRole('button')
  render(<TaskWorkbenchPanel insertTemplateRef={insertTemplateRef} onSubmit={submit} />)
  const composer = screen.getByLabelText('任务内容')
  fireEvent.change(composer, { target: { value: 'my draft' } })
  fireEvent.click(open)
  const insert = await screen.findByRole('button', { name: /insert into prompt|填入指令|insert_template/i })
  expect(composer).toHaveValue('my draft')
  fireEvent.click(insert)
  expect(composer).toHaveValue('my draft\ngeneric report')
  expect(submit).not.toHaveBeenCalled()
})
