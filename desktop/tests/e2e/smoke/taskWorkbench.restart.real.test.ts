import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, test, type ElectronApplication, type Page } from '@playwright/test'

import { createProfileEnvironment } from '../../../scripts/e2e/regression/lifecycle'
import { getRunPaths } from '../../../scripts/e2e/regression/paths'
import { selectSidebarApp } from '../regression/helpers/navigation'
import { closeElectronApp, launchSmokeElectron } from './fixtures/electron.fixture'
import { uiLocator } from './utils/uiLocator'

// Opt-in: real WSL Hermes + live local gateway, plus closing and relaunching Electron on the same profile.
const enabled = process.env.RUN_WSL_HERMES_RESTART_E2E === '1'
const GATEWAY = process.env.WSL_E2E_GATEWAY ?? 'http://127.0.0.1:18541/v1'
const MODEL = process.env.WSL_E2E_MODEL ?? 'qwen2.5-7b'
const RELAY_PYTHON = path.resolve(__dirname, '../../../../.m1/h314/Scripts/python.exe')

const SOURCE_FILES: Record<string, string> = {
  'a.md': '- [ ] Check invoice 842\n- [x] Archive 011\n- [ ] Review quote 317\n',
  'b.md': '- [ ] Schedule demo 625\n'
}
const GOLDEN_REPORT = 'a.md: Check invoice 842\na.md: Review quote 317\nb.md: Schedule demo 625\n'
const EVIDENCE_DIR = path.resolve(__dirname, '../../../../handoff/evidence')
const EVIDENCE_PREFIX = process.env.WSL_E2E_EVIDENCE_PREFIX ?? 'T14-restart'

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

async function launch(runtimeRoot: string): Promise<{ app: ElectronApplication; page: Page }> {
  const paths = getRunPaths(runtimeRoot)
  const env = createProfileEnvironment(paths, 'authenticated')
  const launchEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) if (value !== undefined) launchEnv[key] = value
  delete launchEnv.ELECTRON_RENDERER_URL
  delete launchEnv.CS_TASK_WORKBENCH_REPLAY
  launchEnv.NODE_ENV = 'development'
  launchEnv.CS_DEV_PROFILE_ROOT = path.join(paths.profiles, 'authenticated')
  launchEnv.CS_TASK_WORKBENCH = '1'

  const app = await launchSmokeElectron({ args: ['.'], env: launchEnv, timeout: 60_000 })
  const page = await waitForMainWindow(app)
  await expect(page.locator('#root')).toBeVisible()
  const languageSelect = page.locator('[data-onboarding-language-select]')
  // A relaunch may restore the last route (/app/task-workbench) instead of landing on chat.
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
  return { app, page }
}

test.describe('real Hermes task workbench restart revalidation', () => {
  test.skip(!enabled, 'Set RUN_WSL_HERMES_RESTART_E2E=1 with a live gateway to run the restart e2e')
  test('re-issues a fresh approval after restart and never reuses the old approval', async () => {
    test.setTimeout(420_000)
    const workspace = mkdtempSync(path.join(tmpdir(), 'oad-tw-restart-'))
    const runtimeRoot = mkdtempSync(path.join(tmpdir(), 'cs-e2e-'))
    for (const [name, content] of Object.entries(SOURCE_FILES)) {
      writeFileSync(path.join(workspace, name), content, 'utf8')
    }
    mkdirSync(EVIDENCE_DIR, { recursive: true })

    let app: ElectronApplication | null = null
    try {
      // First launch: configure real Hermes and get to a pending write approval, then quit without deciding.
      const first = await launch(runtimeRoot)
      app = first.app
      const page = first.page

      await selectSidebarApp(page, 'Task Workbench')
      await expect(page.getByTestId('tw-page')).toBeVisible({ timeout: 30_000 })
      await expect(page.getByTestId('tw-config')).toBeVisible({ timeout: 60_000 })

      await page.getByTestId('tw-gateway-url').fill(GATEWAY)
      await page.getByTestId('tw-model').fill(MODEL)
      await page.getByTestId('tw-relay-python').fill(RELAY_PYTHON)
      await page.getByTestId('tw-save-config').click()
      await expect(page.getByTestId('tw-config-message')).toContainText('真实 Hermes 模式已就绪', { timeout: 60_000 })
      await expect(page.getByTestId('tw-info-banner')).toHaveAttribute('data-mode', 'hermes', { timeout: 60_000 })

      await page.getByTestId('tw-source-dir').fill(workspace)
      await page.getByTestId('tw-scan-dir').click()
      await expect(page.getByTestId('tw-input-summary')).toContainText('b.md')
      await page.getByLabel('任务内容').fill('列出所有未完成事项。')
      await page.getByTestId('task-send').click()

      const oldDialog = page.getByTestId('approval-dialog')
      await expect(oldDialog).toBeVisible({ timeout: 180_000 })
      const oldApprovalId = await oldDialog.getAttribute('data-approval-id')
      expect(oldApprovalId).toBeTruthy()
      expect(existsSync(path.join(workspace, 'report.md'))).toBe(false)

      await closeElectronApp(app)
      app = null

      // Second launch on the same profile: reconciliation must issue a fresh approval with a restart notice.
      const second = await launch(runtimeRoot)
      app = second.app
      const page2 = second.page

      if (
        !(await page2
          .getByTestId('tw-page')
          .isVisible()
          .catch(() => false))
      ) {
        await selectSidebarApp(page2, 'Task Workbench')
      }
      await expect(page2.getByTestId('tw-page')).toBeVisible({ timeout: 30_000 })
      const historyRows = page2.getByTestId('history-state')
      await expect(historyRows).toHaveCount(1, { timeout: 30_000 })
      await expect(historyRows.first()).toHaveAttribute('data-state', 'awaitingApproval')
      await historyRows.first().click()

      const newDialog = page2.getByTestId('approval-dialog')
      await expect(newDialog).toBeVisible({ timeout: 30_000 })
      const newApprovalId = await newDialog.getAttribute('data-approval-id')
      expect(newApprovalId).toBeTruthy()
      expect(newApprovalId).not.toBe(oldApprovalId)
      await expect(newDialog.getByTestId('approval-restart-notice')).toContainText('旧批准已失效')
      await expect(newDialog.getByTestId('approval-content')).toContainText('a.md: Check invoice 842')
      await expect(newDialog.getByTestId('approval-content')).toContainText('b.md: Schedule demo 625')
      expect(existsSync(path.join(workspace, 'report.md'))).toBe(false)
      await page2.screenshot({ path: path.join(EVIDENCE_DIR, `${EVIDENCE_PREFIX}-reapproval.png`) })

      await newDialog.getByRole('button', { name: '批准写入' }).click()
      await expect(page2.getByTestId('task-state')).toHaveAttribute('data-state', 'succeeded', { timeout: 20_000 })
      await expect(page2.getByTestId('tw-page-error')).toHaveCount(0)
      await expect(page2.getByTestId('task-artifact')).toBeVisible({ timeout: 10_000 })
      expect(readFileSync(path.join(workspace, 'report.md'), 'utf8').trimEnd()).toBe(GOLDEN_REPORT.trimEnd())
      for (const [name, content] of Object.entries(SOURCE_FILES)) {
        expect(readFileSync(path.join(workspace, name), 'utf8')).toBe(content)
      }
      await page2.screenshot({ path: path.join(EVIDENCE_DIR, `${EVIDENCE_PREFIX}-succeeded.png`) })
    } finally {
      if (app) await closeElectronApp(app).catch(() => undefined)
      rmSync(workspace, { recursive: true, force: true })
      // Chromium may keep a lock on the isolated profile briefly after quit; cleanup is best-effort.
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      try {
        rmSync(runtimeRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
      } catch {
        // The OS temp directory will be reclaimed eventually; do not turn a green e2e red on cleanup.
      }
    }
  })
})
