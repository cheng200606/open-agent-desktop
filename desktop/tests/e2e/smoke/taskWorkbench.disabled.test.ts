import { mkdirSync } from 'node:fs'
import path from 'node:path'

import { selectSidebarApp } from '../regression/helpers/navigation'
import { expect, test } from './fixtures/electron.fixture'
import { uiLocator } from './utils/uiLocator'

// Feature flag off: the app must keep the original chat as the landing surface and expose history read-only.
process.env.CS_TASK_WORKBENCH = '0'
delete process.env.CS_TASK_WORKBENCH_REPLAY

const EVIDENCE_DIR = path.resolve(__dirname, '../../../../handoff/evidence')

test('Task Workbench: flag off keeps the original chat and disables all workbench actions', async ({
  mainWindow: page
}) => {
  test.setTimeout(90_000)
  const languageSelect = page.locator('[data-onboarding-language-select]')
  await expect(uiLocator(page, 'chat.composer').or(languageSelect).filter({ visible: true }).first()).toBeVisible()
  if (await languageSelect.isVisible()) {
    await languageSelect.getByRole('combobox').click()
    await page.getByRole('option', { name: 'English', exact: false }).click()
    await page.getByRole('button', { name: 'Set up later', exact: true }).click()
  }

  // Original chat is still the landing surface.
  await expect(uiLocator(page, 'chat.composer').filter({ visible: true }).first()).toBeVisible()

  await selectSidebarApp(page, 'Task Workbench')
  await expect(page.getByTestId('tw-page')).toBeVisible({ timeout: 30_000 })
  const banner = page.getByTestId('tw-info-banner')
  await expect(banner).toHaveAttribute('data-mode', 'disabled')
  await expect(banner).toContainText('CS_TASK_WORKBENCH')

  const panel = page.getByTestId('task-workbench')
  await expect(panel).toHaveAttribute('data-readonly', 'true')
  await expect(page.getByLabel('任务内容')).toBeDisabled()
  await expect(page.getByTestId('task-send')).toBeDisabled()
  await expect(page.getByTestId('tw-source-dir')).toBeDisabled()
  await expect(page.getByTestId('tw-scan-dir')).toBeDisabled()

  mkdirSync(EVIDENCE_DIR, { recursive: true })
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'T14-flag-off.png') })
})