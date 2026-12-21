import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { selectSidebarApp } from '../regression/helpers/navigation'
import { expect, test } from './fixtures/electron.fixture'
import { uiLocator } from './utils/uiLocator'

// Must be set before the fixture launches Electron; the main process reads it at runtime init.
process.env.CS_TASK_WORKBENCH_REPLAY = '1'

const SOURCE_FILES: Record<string, string> = {
  'a.md': '- [ ] Check invoice 842\n- [x] Archive 011\n- [ ] Review quote 317\n',
  'b.md': '- [ ] Schedule demo 625\n'
}

const GOLDEN_REPORT = 'a.md: Check invoice 842\na.md: Review quote 317\nb.md: Schedule demo 625\n'
const EVIDENCE_DIR = path.resolve(__dirname, '../../../../handoff/evidence')

test('Task Workbench: replay mode rejects once, approves once and persists the report', async ({
  mainWindow: page
}) => {
  test.setTimeout(150_000)
  const workspace = mkdtempSync(path.join(tmpdir(), 'oad-tw-e2e-'))
  for (const [name, content] of Object.entries(SOURCE_FILES)) {
    writeFileSync(path.join(workspace, name), content, 'utf8')
  }

  try {
    // Onboarding (fresh isolated profile).
    const languageSelect = page.locator('[data-onboarding-language-select]')
    await expect(uiLocator(page, 'chat.composer').or(languageSelect).filter({ visible: true }).first()).toBeVisible()
    if (await languageSelect.isVisible()) {
      await languageSelect.getByRole('combobox').click()
      await page.getByRole('option', { name: 'English', exact: false }).click()
      await page.getByRole('button', { name: 'Set up later', exact: true }).click()
    }

    await selectSidebarApp(page, 'Task Workbench')
    await expect(page.getByTestId('tw-page')).toBeVisible({ timeout: 30_000 })
    const banner = page.getByTestId('tw-info-banner')
    await expect(banner).toBeVisible()
    await expect(banner).toHaveAttribute('data-mode', 'replay')
    await expect(banner).toContainText('合成回放模式')

    // Pick the working directory via text input + scan (dialog path is covered by unit wiring).
    await page.getByTestId('tw-source-dir').fill(workspace)
    await page.getByTestId('tw-scan-dir').click()
    await expect(page.getByTestId('tw-input-summary')).toContainText('a.md')
    await expect(page.getByTestId('tw-input-summary')).toContainText('b.md')

    const composer = page.getByLabel('任务内容')
    const send = page.getByTestId('task-send')
    const state = page.getByTestId('task-state')
    const reportPath = path.join(workspace, 'report.md')

    // Round 1: reject — nothing may be written to the real directory.
    await composer.fill('列出所有未完成事项。')
    await send.click()
    const dialog = page.getByTestId('approval-dialog')
    await expect(dialog).toBeVisible({ timeout: 30_000 })
    await expect(state).toHaveAttribute('data-state', 'awaitingApproval')
    await expect(dialog.getByTestId('approval-content')).toContainText('a.md: Check invoice 842')
    await expect(dialog.getByTestId('approval-content')).toContainText('b.md: Schedule demo 625')
    expect(existsSync(reportPath)).toBe(false)
    mkdirSync(EVIDENCE_DIR, { recursive: true })
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'T10-approval.png') })
    await dialog.getByRole('button', { name: '拒绝写入' }).click()
    await expect(state).toHaveAttribute('data-state', 'rejected', { timeout: 15_000 })
    expect(existsSync(reportPath)).toBe(false)

    // Round 2: approve — the report appears with the validated content.
    await composer.fill('再列一次未完成事项。')
    await send.click()
    await expect(dialog).toBeVisible({ timeout: 30_000 })
    await dialog.getByRole('button', { name: '批准写入' }).click()
    await expect(state).toHaveAttribute('data-state', 'succeeded', { timeout: 15_000 })
    await expect(page.getByTestId('tw-page-error')).toHaveCount(0)
    await expect(page.getByTestId('task-artifact')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByTestId('artifact-name')).toHaveText('report.md')
    expect(readFileSync(reportPath, 'utf8')).toBe(GOLDEN_REPORT)
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'T10-succeeded.png') })

    // Original inputs untouched.
    for (const [name, content] of Object.entries(SOURCE_FILES)) {
      expect(readFileSync(path.join(workspace, name), 'utf8')).toBe(content)
    }

    // History keeps both tasks (rejected + succeeded) and reloads a past task on click.
    await expect(page.getByTestId('history-state')).toHaveCount(2)
    const firstHistory = page.getByTestId('history-state').last()
    await expect(firstHistory).toHaveAttribute('data-state', 'rejected')
    await firstHistory.click()
    await expect(state).toHaveAttribute('data-state', 'rejected')
  } finally {
    rmSync(workspace, { recursive: true, force: true })
  }
})
