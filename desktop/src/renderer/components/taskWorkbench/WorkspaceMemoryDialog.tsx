import { BookOpen } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button, Dialog, DialogHeader, DialogContent, DialogTitle, DialogDescription } from '@cherrystudio/ui'
import { ipcApi } from '@renderer/ipc'
import type { WorkspaceMemory, WorkspaceMemoryChange } from '@shared/ipc/schemas/taskWorkbench'

export function WorkspaceMemoryDialog({
  directory,
  onInsert
}: {
  directory: string
  onInsert?: (text: string) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [state, setState] = useState<WorkspaceMemory>()
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState<string>()
  const [search, setSearch] = useState('')
  const [deleting, setDeleting] = useState<string>()
  const [message, setMessage] = useState('')
  function reset() {
    setEditing(undefined)
    setDraft('')
    setDeleting(undefined)
    setSearch('')
  }
  async function request(action?: WorkspaceMemoryChange['action']) {
    setBusy(true)
    setMessage('')
    try {
      const result = await ipcApi.request('task_workbench.memory', {
        path: directory,
        change: action && state ? { workspace: state.workspace, revision: state.revision, action } : undefined
      })
      setState(result.state)
      if (result.error === 'blocked') setMessage(t('task_workbench.memory_blocked'))
      else {
        reset()
        if (result.error === 'conflict') setMessage(t('agent.preview_pane.edit.conflict.title'))
      }
    } catch {
      setState(undefined)
      reset()
      setMessage(t('common.error'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => {
          setOpen(true)
          void request()
        }}>
        <BookOpen className="size-4" />
        {t('task_workbench.memory')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          setOpen(value)
          if (!value) {
            reset()
            setState(undefined)
          }
        }}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>{t('task_workbench.memory')}</DialogTitle>
            <DialogDescription className="break-all">{directory}</DialogDescription>
          </DialogHeader>
          <fieldset disabled={busy} className="flex max-h-[65vh] min-w-0 flex-col gap-3 overflow-y-auto text-sm">
            {message && <p role="status">{message}</p>}
            {state ? (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={state.enabled}
                  onChange={(e) => void request({ kind: 'toggle', enabled: e.currentTarget.checked })}
                />
                {t('common.enabled')}
              </label>
            ) : (
              <Button variant="outline" onClick={() => void request()}>
                {busy ? t('common.loading') : t('common.retry')}
              </Button>
            )}
            {state?.enabled && (
              <>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={!!state.captureTemplates}
                    onChange={(e) => void request({ kind: 'capture', enabled: e.currentTarget.checked })}
                  />
                  {t('task_workbench.capture_templates')}
                </label>
                <textarea
                  className="rounded-lg border border-border bg-background p-2"
                  aria-label={editing ? t('common.edit') : t('common.add')}
                  value={draft}
                  maxLength={512}
                  onChange={(e) => setDraft(e.currentTarget.value)}
                />
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    disabled={!draft.trim()}
                    onClick={() => void request({ kind: 'save', id: editing, text: draft })}>
                    {t('common.save')}
                  </Button>
                  {editing && (
                    <Button size="sm" variant="ghost" onClick={reset}>
                      {t('common.cancel')}
                    </Button>
                  )}
                  <span className="ml-auto text-muted-foreground">{state.notes.length}/32</span>
                </div>
                <input
                  type="search"
                  className="rounded-lg border border-border bg-background p-2"
                  aria-label={t('common.search')}
                  placeholder={t('common.search')}
                  value={search}
                  onChange={(e) => setSearch(e.currentTarget.value)}
                />
                {state.notes
                  .filter((note) => note.versions[0].text.toLowerCase().includes(search.trim().toLowerCase()))
                  .map(({ id, versions, template }) => (
                    <article key={id} className="space-y-2 border-t border-border py-2">
                      {template && (
                        <div className="flex items-center gap-2">
                          <label className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={template.active}
                              onChange={(e) => void request({ kind: 'activate', id, enabled: e.currentTarget.checked })}
                            />
                            {t('common.prompt')}
                          </label>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={!template.active || !onInsert}
                            onClick={() => {
                              onInsert?.(versions[0].text)
                              setOpen(false)
                              reset()
                              setState(undefined)
                            }}>
                            {t('task_workbench.insert_template')}
                          </Button>
                        </div>
                      )}
                      <p className="whitespace-pre-wrap break-all">{versions[0].text}</p>
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="mr-auto text-xs text-muted-foreground">
                          {new Date(versions[0].at).toLocaleString()}
                        </span>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            void navigator.clipboard.writeText(versions[0].text).then(
                              () => setMessage(t('agent.memory.copied')),
                              () => setMessage(t('agent.memory.copy_failed'))
                            )
                          }>
                          {t('common.copy')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setEditing(id)
                            setDraft(versions[0].text)
                            setDeleting(undefined)
                          }}>
                          {t('common.edit')}
                        </Button>
                        {deleting === id ? (
                          <>
                            <Button variant="outline" size="sm" onClick={() => void request({ kind: 'delete', id })}>
                              {t('common.delete_permanently')}
                            </Button>
                            <Button variant="ghost" size="sm" onClick={() => setDeleting(undefined)}>
                              {t('common.cancel')}
                            </Button>
                          </>
                        ) : (
                          <Button variant="ghost" size="sm" onClick={() => setDeleting(id)}>
                            {t('common.delete')}
                          </Button>
                        )}
                      </div>
                      {versions.length > 1 && (
                        <details>
                          <summary className="cursor-pointer text-xs text-muted-foreground">
                            {t('agent.diff.scope_group.history')}
                          </summary>
                          {versions.slice(1).map((version) => (
                            <div className="my-2 break-all" key={version.at}>
                              <p>{version.text}</p>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => void request({ kind: 'save', id, text: version.text })}>
                                {t('chat.input.restore')} · {new Date(version.at).toLocaleString()}
                              </Button>
                            </div>
                          ))}
                        </details>
                      )}
                    </article>
                  ))}
              </>
            )}
          </fieldset>
        </DialogContent>
      </Dialog>
    </>
  )
}
