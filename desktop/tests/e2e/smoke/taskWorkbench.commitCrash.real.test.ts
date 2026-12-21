import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import type { Mode, PathLike } from 'node:fs'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, test, type ElectronApplication, type Page } from '@playwright/test'

import { createProfileEnvironment } from '../../../scripts/e2e/regression/lifecycle'
import { getRunPaths } from '../../../scripts/e2e/regression/paths'
import { selectSidebarApp } from '../regression/helpers/navigation'
import { closeElectronApp, launchSmokeElectron } from './fixtures/electron.fixture'
import { uiLocator } from './utils/uiLocator'

const enabled = process.env.RUN_TASK_COMMIT_CRASH_E2E === '1'
const EVIDENCE_DIR = path.resolve(process.cwd(), '../handoff/evidence')
const GOLDEN_REPORT = 'a.md: Check invoice 842\na.md: Review quote 317\nb.md: Schedule demo 625\n'
const SOURCE_FILES: Record<string, string> = {
  'a.md': '- [ ] Check invoice 842\n- [x] Archive 011\n- [ ] Review quote 317\n',
  'b.md': '- [ ] Schedule demo 625\n'
}

type CrashPhase = 'after_intent' | 'temp_written' | 'before_rename' | 'after_rename'
interface TaskEventView {
  readonly type: string
  readonly seq: number
}
interface TaskView {
  readonly task: {
    readonly state: string
    readonly revision: number
    readonly error?: { readonly code: string; readonly message: string }
  } | null
  readonly events: readonly TaskEventView[]
}

async function waitForMainWindow(app: ElectronApplication): Promise<Page> {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    for (const window of app.windows()) {
      if (/\/windows\/main\/index\.html(?:[?#]|$)/.test(window.url())) {
        await window.waitForSelector('#root', { state: 'attached', timeout: 60_000 })
        return window
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error('Main window did not open')
}

function reapCrashedElectronChildren(pid: number | undefined): void {
  if (process.platform !== 'win32' || !pid) return
  // process.exit() is intentionally abrupt. Playwright waits for the browser main process,
  // but a crashed Electron can leave renderer/GPU children holding the isolated profile.
  // Restrict cleanup to direct Electron children of this exact, already-recorded parent PID.
  const script = `$parentPid = ${pid}; Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq $parentPid -and $_.Name -eq 'electron.exe' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
  execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    stdio: 'ignore',
    timeout: 10_000,
    windowsHide: true
  })
}

async function closeAndReap(app: ElectronApplication, knownPid?: number): Promise<void> {
  const child = (() => {
    try {
      return app.process()
    } catch {
      return undefined
    }
  })()
  const pid = knownPid ?? child?.pid
  try {
    if (child) {
      await Promise.race([
        closeElectronApp(app).catch(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, 20_000))
      ])
      if (child.exitCode === null && child.signalCode === null && pid) {
        execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          timeout: 10_000,
          windowsHide: true
        })
      }
    }
  } catch {
    // Cleanup is best-effort here; the original test assertion must remain authoritative.
  } finally {
    reapCrashedElectronChildren(pid)
  }
}

async function launch(runtimeRoot: string): Promise<{ app: ElectronApplication; page: Page }> {
  const paths = getRunPaths(runtimeRoot)
  const env = createProfileEnvironment(paths, 'authenticated')
  const launchEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) if (value !== undefined) launchEnv[key] = value
  delete launchEnv.ELECTRON_RENDERER_URL
  launchEnv.NODE_ENV = 'development'
  launchEnv.CS_DEV_PROFILE_ROOT = path.join(paths.profiles, 'authenticated')
  launchEnv.CS_TASK_WORKBENCH = '1'
  launchEnv.CS_TASK_WORKBENCH_REPLAY = '1'

  console.log('A07 launch: starting Electron')
  const app = await launchSmokeElectron({ args: ['.'], env: launchEnv, timeout: 60_000 })
  console.log('A07 launch: driver connected; waiting for main window')
  const page = await waitForMainWindow(app)
  console.log('A07 launch: main window ready')
  await expect(page.locator('#root')).toBeVisible()
  const languageSelect = page.locator('[data-onboarding-language-select]')
  await expect(
    uiLocator(page, 'chat.composer')
      .or(languageSelect)
      .or(page.getByTestId('tw-page'))
      .filter({ visible: true })
      .first()
  ).toBeVisible()
  if (await languageSelect.isVisible()) {
    await languageSelect.getByRole('combobox').click()
    await page.getByRole('option', { name: 'English', exact: false }).click()
    await page.getByRole('button', { name: 'Set up later', exact: true }).click()
  }
  if (
    !(await page
      .getByTestId('tw-page')
      .isVisible()
      .catch(() => false))
  ) {
    await selectSidebarApp(page, 'Task Workbench')
  }
  await expect(page.getByTestId('tw-page')).toBeVisible({ timeout: 30_000 })
  console.log('A07 launch: workbench ready')
  return { app, page }
}

/** Mutates only the crashed Electron main process's built-in fs module; the product build has no test hook. */
async function armCommitCrash(app: ElectronApplication, workspace: string, phase: CrashPhase): Promise<void> {
  await app.evaluate(
    (_electron, input: { workspace: string; phase: CrashPhase }) => {
      const fs = process.getBuiltinModule('node:fs')
      const nodePath = process.getBuiltinModule('node:path')
      const original = {
        open: fs.openSync,
        close: fs.closeSync,
        rename: fs.renameSync
      }
      const tempByFd = new Map<number, string>()
      const isCommitTemp = (value: PathLike): boolean => {
        const candidate = nodePath.resolve(String(value))
        return (
          nodePath.dirname(candidate).toLowerCase() === nodePath.resolve(input.workspace).toLowerCase() &&
          /^\.[^/\\]+\.\d+\.[a-f0-9]{12}\.tmp$/.test(nodePath.basename(candidate))
        )
      }
      const exit = (code: number): never => {
        const report = nodePath.join(input.workspace, 'report.md')
        const snapshot = {
          phase: input.phase,
          code,
          pid: process.pid,
          observedAtMs: Date.now(),
          processType: process.type,
          termination: 'process.abort',
          reportExists: fs.existsSync(report),
          reportContent: fs.existsSync(report) ? fs.readFileSync(report, 'utf8') : null,
          files: fs.readdirSync(input.workspace)
        }
        const marker = nodePath.join(input.workspace, `.a07-${input.phase}.json`)
        const markerFd = original.open(marker, 'w', 0o600)
        try {
          fs.writeSync(markerFd, JSON.stringify(snapshot))
        } finally {
          original.close(markerFd)
        }
        // Electron's process.exit() returned in the observed Windows run, allowing the synchronous
        // commit to continue and producing a false post-crash report. Abort is a real process crash.
        process.abort()
      }
      fs.openSync = ((file: PathLike, flags: string | number, mode?: Mode) => {
        if (input.phase === 'after_intent' && isCommitTemp(file)) exit(91)
        const fd = original.open(file, flags, mode)
        if (typeof fd === 'number' && isCommitTemp(file)) tempByFd.set(fd, String(file))
        return fd
      }) as typeof fs.openSync
      fs.closeSync = ((fd: number) => {
        const isCommit = tempByFd.has(fd)
        original.close(fd)
        tempByFd.delete(fd)
        if (input.phase === 'temp_written' && isCommit) exit(92)
      }) as typeof fs.closeSync
      fs.renameSync = ((oldPath: PathLike, newPath: PathLike) => {
        if (
          isCommitTemp(oldPath) &&
          nodePath.resolve(String(newPath)) === nodePath.join(input.workspace, 'report.md')
        ) {
          if (input.phase === 'before_rename') exit(93)
          original.rename(oldPath, newPath)
          if (input.phase === 'after_rename') exit(94)
          return
        }
        original.rename(oldPath, newPath)
      }) as typeof fs.renameSync
    },
    { workspace, phase }
  )
}

async function crashAtApproval(
  page: Page,
  app: ElectronApplication,
  workspace: string,
  phase: CrashPhase
): Promise<string> {
  console.log(`A07 ${phase}: scanning workspace`)
  await page.getByTestId('tw-source-dir').fill(workspace)
  await page.getByTestId('tw-scan-dir').click()
  await expect(page.getByTestId('tw-input-summary')).toContainText('b.md')
  await page.getByLabel('任务内容').fill('列出所有未完成事项。')
  await page.getByTestId('task-send').click()
  const dialog = page.getByTestId('approval-dialog')
  await expect(dialog).toBeVisible({ timeout: 30_000 })
  await expect(dialog.getByTestId('approval-content')).toContainText('a.md: Check invoice 842')
  const row = page
    .locator('li[data-task-id]')
    .filter({ has: page.getByTestId('history-state') })
    .first()
  const taskId = await row.getAttribute('data-task-id')
  expect(taskId).toBeTruthy()
  console.log(`A07 ${phase}: approval visible; arming main-process crash`)
  await armCommitCrash(app, workspace, phase)
  console.log(`A07 ${phase}: crash armed; approving`)
  await observeCrash(app, phase, () => dialog.getByRole('button', { name: '批准写入' }).click())
  return taskId!
}

async function observeCrash(app: ElectronApplication, phase: string, trigger: () => Promise<void>) {
  const child = app.process()
  const exited = once(child, 'exit')
  await trigger().catch(() => undefined)
  let exitTimer: NodeJS.Timeout | undefined
  try {
    const [code, signal] = (await Promise.race([
      exited,
      new Promise<never>((_resolve, reject) => {
        exitTimer = setTimeout(
          () => reject(new Error(`Timed out waiting for the injected ${phase} main-process crash`)),
          15_000
        )
      })
    ])) as [number | null, string | null]
    expect({ code, signal }).toEqual(
      process.platform === 'win32' ? { code: 134, signal: null } : { code: null, signal: 'SIGABRT' }
    )
  } finally {
    if (exitTimer) clearTimeout(exitTimer)
  }
  await closeAndReap(app, child.pid)
  console.log(`A07 ${phase}: crash observed and process tree reclaimed`)
}

async function readTask(page: Page, taskId: string): Promise<TaskView> {
  return page.evaluate(async (id) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return (await Promise.race([
        window.api.ipcApi.request('task_workbench.get', { taskId: id }).then((value) => {
          const result = value as { ok: true; data: TaskView } | { ok: false; error: { message: string } }
          if (!result.ok) throw new Error(result.error.message)
          return result.data
        }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`Timed out reading task ${id}`)), 5_000)
        })
      ])) as TaskView
    } finally {
      if (timer) clearTimeout(timer)
    }
  }, taskId)
}

async function selectHistory(page: Page, taskId: string): Promise<void> {
  const row = page.locator(`li[data-task-id="${taskId}"]`)
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.getByRole('button').click()
}

function commitTemps(workspace: string): string[] {
  return readdirSync(workspace).filter((name) => /^\.report\.md\.\d+\.[a-f0-9]{12}\.tmp$/.test(name))
}

test.describe('A07 real Electron process crash during approved commit', () => {
  test.skip(!enabled, 'Set RUN_TASK_COMMIT_CRASH_E2E=1 to run the real commit crash matrix')

  test('reviews changed inputs after interruption without sending or writing automatically', async () => {
    test.setTimeout(120_000)
    const workspace = mkdtempSync(path.join(tmpdir(), 'oad-checkpoint-'))
    const runtimeRoot = mkdtempSync(path.join(tmpdir(), 'cs-e2e-checkpoint-'))
    let app: ElectronApplication | null = null
    try {
      for (const [name, content] of Object.entries(SOURCE_FILES)) writeFileSync(path.join(workspace, name), content)
      const first = await launch(runtimeRoot)
      app = first.app
      await first.page.getByTestId('tw-source-dir').fill(workspace)
      await first.page.getByTestId('tw-scan-dir').click()
      await expect(first.page.getByTestId('tw-input-summary')).toContainText('b.md')
      await first.page.getByLabel('任务内容').fill('列出所有未完成事项。')
      await app.evaluate(() => {
        const fs = process.getBuiltinModule('node:fs')
        const read = fs.readFileSync
        fs.readFileSync = new Proxy(read, {
          apply(target, receiver, args) {
            if (/staging-[a-f0-9-]+[\\/]inputs[\\/]a\.md$/i.test(String(args[0]))) process.abort()
            return Reflect.apply(target, receiver, args)
          }
        })
      })
      await observeCrash(app, 'staged_read', () => first.page.getByTestId('task-send').click())
      app = null
      writeFileSync(path.join(workspace, 'a.md'), '- [ ] Updated invoice\n')
      writeFileSync(path.join(workspace, 'new.md'), '- [ ] Out of scope\n')
      const second = await launch(runtimeRoot)
      app = second.app
      const page = second.page
      const original = page.getByTestId('history-state')
      await expect(original).toHaveAttribute('data-state', 'interrupted')
      await original.click()
      await page.getByRole('button', { name: 'Review original inputs' }).click()
      const review = page.getByRole('dialog', { name: 'Review original inputs' })
      await expect(review.getByRole('listitem').filter({ hasText: 'a.md' })).toContainText('→')
      await expect(review.getByRole('listitem').filter({ hasText: 'b.md' })).toContainText('=')
      await expect(review).not.toContainText('new.md')
      await page.screenshot({ path: path.join(EVIDENCE_DIR, 'T25-review.png') })
      await review.getByRole('button', { name: 'Confirm' }).click()
      await expect(page.getByTestId('tw-input-summary')).toContainText('b.md')
      await expect(page.getByTestId('tw-input-summary')).not.toContainText('new.md')
      await expect(original).toHaveCount(1)
      await page.getByLabel('任务内容').fill('重新整理待办')
      await page.getByTestId('task-send').click()
      await expect(page.getByTestId('approval-content')).toContainText('a.md: Updated invoice')
      await expect(page.getByTestId('approval-content')).not.toContainText('Out of scope')
      expect(existsSync(path.join(workspace, 'report.md'))).toBe(false)
      await page.getByRole('button', { name: '批准写入', exact: true }).click()
      await expect(page.getByTestId('task-state')).toHaveAttribute('data-state', 'succeeded')
      expect(readFileSync(path.join(workspace, 'report.md'), 'utf8').trimEnd()).toBe(
        'a.md: Updated invoice\nb.md: Schedule demo 625'
      )
    } finally {
      if (app) await closeAndReap(app)
      rmSync(workspace, { recursive: true, force: true })
      rmSync(runtimeRoot, { recursive: true, force: true, maxRetries: 30, retryDelay: 500 })
    }
  })

  for (const phase of ['after_intent', 'temp_written', 'before_rename', 'after_rename'] as const) {
    test(`reconciles ${phase} without duplicating or losing the approved write`, async () => {
      test.setTimeout(180_000)
      const workspace = mkdtempSync(path.join(tmpdir(), `oad-a07-${phase}-`))
      const runtimeRoot = mkdtempSync(path.join(tmpdir(), 'cs-e2e-a07-'))
      for (const [name, content] of Object.entries(SOURCE_FILES)) writeFileSync(path.join(workspace, name), content)
      mkdirSync(EVIDENCE_DIR, { recursive: true })
      let app: ElectronApplication | null = null
      let primaryError: unknown
      try {
        const first = await launch(runtimeRoot)
        app = first.app
        const taskId = await crashAtApproval(first.page, first.app, workspace, phase)
        app = null
        const report = path.join(workspace, 'report.md')
        const marker = path.join(workspace, `.a07-${phase}.json`)
        expect(existsSync(marker), 'the real main-process crash hook must record its exit snapshot').toBe(true)
        const crashSnapshot = JSON.parse(readFileSync(marker, 'utf8')) as Record<string, unknown>
        let crashedPidAlive = false
        if (typeof crashSnapshot.pid === 'number') {
          try {
            process.kill(crashSnapshot.pid, 0)
            crashedPidAlive = true
          } catch {
            crashedPidAlive = false
          }
        }
        expect(crashedPidAlive).toBe(false)
        writeFileSync(
          path.join(EVIDENCE_DIR, `T15-A07-${phase}-post-crash.json`),
          JSON.stringify(
            {
              taskId,
              observedAtMs: Date.now(),
              markerStat: { birthtimeMs: statSync(marker).birthtimeMs, mtimeMs: statSync(marker).mtimeMs },
              ...crashSnapshot,
              crashedPidAlive,
              reportExistsAfterExit: existsSync(report),
              reportStatAfterExit: existsSync(report)
                ? {
                    birthtimeMs: statSync(report).birthtimeMs,
                    mtimeMs: statSync(report).mtimeMs,
                    bytes: statSync(report).size
                  }
                : null,
              reportContentAfterExit: existsSync(report) ? readFileSync(report, 'utf8') : null,
              filesAfterExit: readdirSync(workspace)
            },
            null,
            2
          )
        )
        expect(existsSync(report), JSON.stringify(crashSnapshot)).toBe(phase === 'after_rename')

        const second = await launch(runtimeRoot)
        app = second.app
        await selectHistory(second.page, taskId)
        const view = await readTask(second.page, taskId)
        expect(view.events.filter((event) => event.type === 'commit.intent')).toHaveLength(1)
        expect(view.task?.error?.code ?? '').not.toBe('cancelled_by_user')
        if (phase === 'after_rename') {
          expect(view.task?.state).toBe('succeeded')
          expect(readFileSync(report, 'utf8').trimEnd()).toBe(GOLDEN_REPORT.trimEnd())
          expect(view.events.filter((event) => event.type === 'commit.result')).toHaveLength(1)
        } else {
          expect(view.task?.state).toBe('failed')
          expect(view.task?.error?.code).toBe('write_failed')
          expect(view.task?.error?.message).toContain('Commit did not land')
          expect(existsSync(report)).toBe(false)
          expect(view.events.filter((event) => event.type === 'commit.result')).toHaveLength(0)
        }
        expect(commitTemps(workspace), 'interrupted commit temp files must not be left in the user workspace').toEqual(
          []
        )
        await expect(second.page.getByTestId('approval-dialog')).toHaveCount(0)
        await second.page.screenshot({ path: path.join(EVIDENCE_DIR, `T15-A07-${phase}-recovery.png`) })

        if (phase === 'after_rename') {
          const before = statSync(report).mtimeMs
          await closeAndReap(app)
          app = null
          const third = await launch(runtimeRoot)
          app = third.app
          await selectHistory(third.page, taskId)
          const replayed = await readTask(third.page, taskId)
          expect(replayed.task?.state).toBe('succeeded')
          expect(replayed.events.filter((event) => event.type === 'commit.intent')).toHaveLength(1)
          expect(replayed.events.filter((event) => event.type === 'commit.result')).toHaveLength(1)
          expect(statSync(report).mtimeMs).toBe(before)
        }
      } catch (error) {
        primaryError = error
        throw error
      } finally {
        if (app) await closeAndReap(app)
        if (primaryError) {
          console.log(`A07 ${phase}: preserving failed workspace ${workspace} and profile ${runtimeRoot}`)
        } else {
          rmSync(workspace, { recursive: true, force: true })
        }
        await new Promise((resolve) => setTimeout(resolve, 1_000))
        if (!primaryError) {
          try {
            rmSync(runtimeRoot, { recursive: true, force: true, maxRetries: 30, retryDelay: 500 })
          } catch (cleanupError) {
            if (!primaryError) throw cleanupError
            console.warn(`A07 primary failure preserved; profile cleanup also failed: ${String(cleanupError)}`)
          }
        }
      }
    })
  }

  test('requires manual inspection when the post-crash target matches neither approved hash', async () => {
    test.setTimeout(180_000)
    const workspace = mkdtempSync(path.join(tmpdir(), 'oad-a07-manual-'))
    const runtimeRoot = mkdtempSync(path.join(tmpdir(), 'cs-e2e-a07-'))
    for (const [name, content] of Object.entries(SOURCE_FILES)) writeFileSync(path.join(workspace, name), content)
    mkdirSync(EVIDENCE_DIR, { recursive: true })
    let app: ElectronApplication | null = null
    try {
      const first = await launch(runtimeRoot)
      app = first.app
      const taskId = await crashAtApproval(first.page, first.app, workspace, 'after_rename')
      app = null
      const report = path.join(workspace, 'report.md')
      writeFileSync(report, 'unrelated external edit\n')
      const second = await launch(runtimeRoot)
      app = second.app
      await selectHistory(second.page, taskId)
      const view = await readTask(second.page, taskId)
      expect(view.task?.state).toBe('failed')
      expect(view.task?.error?.code).toBe('write_failed')
      expect(view.task?.error?.message).toContain('Manual check required')
      expect(view.events.filter((event) => event.type === 'commit.result')).toHaveLength(0)
      expect(readFileSync(report, 'utf8')).toBe('unrelated external edit\n')
      await second.page.screenshot({ path: path.join(EVIDENCE_DIR, 'T15-A07-manual-check.png') })
    } finally {
      if (app) await closeAndReap(app)
      rmSync(workspace, { recursive: true, force: true })
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      rmSync(runtimeRoot, { recursive: true, force: true, maxRetries: 30, retryDelay: 500 })
    }
  })
})
