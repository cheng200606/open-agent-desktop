import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { selectSidebarApp } from '../regression/helpers/navigation'
import { expect, test } from './fixtures/electron.fixture'
import { uiLocator } from './utils/uiLocator'

// Real WSL + Hermes + local OpenAI-compatible gateway run. Opt-in because it needs WSL and a live model.
const enabled = process.env.RUN_WSL_HERMES_E2E === '1'
if (enabled) {
  delete process.env.CS_TASK_WORKBENCH_REPLAY
  process.env.CS_TASK_WORKBENCH = '1'
}

const GATEWAY = process.env.WSL_E2E_GATEWAY ?? 'http://127.0.0.1:18541/v1'
const MODEL = process.env.WSL_E2E_MODEL ?? 'qwen2.5-7b'
const RELAY_PYTHON = path.resolve(__dirname, '../../../../.m1/h314/Scripts/python.exe')

const SOURCE_FILES: Record<string, string> = {
  'a.md': '- [ ] Check invoice 842\n- [x] Archive 011\n- [ ] Review quote 317\n',
  'b.md': '- [ ] Schedule demo 625\n'
}
const GOLDEN_REPORT = 'a.md: Check invoice 842\na.md: Review quote 317\nb.md: Schedule demo 625\n'
const EVIDENCE_DIR = path.resolve(__dirname, '../../../../handoff/evidence')

test.describe('real Hermes task workbench', () => {
  test.skip(!enabled, 'Set RUN_WSL_HERMES_E2E=1 with a live gateway to run the real Hermes Electron e2e')
  test('configures Hermes, rejects once, approves once and validates report.md', async ({ mainWindow: page }) => {
    test.setTimeout(360_000)
    const workspace = mkdtempSync(path.join(tmpdir(), 'oad-tw-real-'))
    for (const [name, content] of Object.entries(SOURCE_FILES)) {
      writeFileSync(path.join(workspace, name), content, 'utf8')
    }
    mkdirSync(EVIDENCE_DIR, { recursive: true })

    try {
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
      await expect(page.getByTestId('tw-config')).toBeVisible({ timeout: 60_000 })

      // Configuration wizard: fill gateway/model/WSL relay Python, test both links, then save.
      await page.getByTestId('tw-gateway-url').fill(GATEWAY)
      await page.getByTestId('tw-model').fill(MODEL)
      await page.getByTestId('tw-relay-python').fill(RELAY_PYTHON)
      await page.getByTestId('tw-test-connection').click()
      const testResult = page.getByTestId('tw-test-result')
      await expect(testResult).toBeVisible({ timeout: 60_000 })
      await expect(testResult).toContainText('连接测试通过')
      await expect(testResult).toContainText('网关直连：通过')
      await expect(testResult).toContainText('WSL 沙箱链路：通过')
      await page.screenshot({ path: path.join(EVIDENCE_DIR, 'T14-real-config.png') })

      await page.getByTestId('tw-save-config').click()
      await expect(page.getByTestId('tw-config-message')).toContainText('真实 Hermes 模式已就绪', { timeout: 60_000 })
      await expect(banner).toHaveAttribute('data-mode', 'hermes')
      await expect(page.getByTestId('tw-isolation-status')).toContainText('已通过')

      await page.getByTestId('tw-source-dir').fill(workspace)
      await page.getByTestId('tw-scan-dir').click()
      await expect(page.getByTestId('tw-input-summary')).toContainText('a.md')
      await expect(page.getByTestId('tw-input-summary')).toContainText('b.md')

      const composer = page.getByLabel('任务内容')
      const send = page.getByTestId('task-send')
      const state = page.getByTestId('task-state')
      const reportPath = path.join(workspace, 'report.md')

      // Round 1: real Hermes generates the draft; reject writes nothing to the real directory.
      await composer.fill('列出所有未完成事项。')
      await send.click()
      const dialog = page.getByTestId('approval-dialog')
      await expect(dialog).toBeVisible({ timeout: 180_000 })
      await expect(state).toHaveAttribute('data-state', 'awaitingApproval')
      await expect(dialog.getByTestId('approval-content')).toContainText('a.md: Check invoice 842')
      await expect(dialog.getByTestId('approval-content')).toContainText('b.md: Schedule demo 625')
      expect(existsSync(reportPath)).toBe(false)
      await page.screenshot({ path: path.join(EVIDENCE_DIR, 'T14-real-approval.png') })
      await dialog.getByRole('button', { name: '拒绝写入' }).click()
      await expect(state).toHaveAttribute('data-state', 'rejected', { timeout: 20_000 })
      expect(existsSync(reportPath)).toBe(false)

      // Round 2: approve writes the validated report and keeps the inputs unchanged.
      await composer.fill('再列一次未完成事项。')
      await send.click()
      await expect(dialog).toBeVisible({ timeout: 180_000 })
      await dialog.getByRole('button', { name: '批准写入' }).click()
      await expect(state).toHaveAttribute('data-state', 'succeeded', { timeout: 20_000 })
      await expect(page.getByTestId('task-artifact')).toBeVisible({ timeout: 10_000 })
      await expect(page.getByTestId('artifact-name')).toHaveText('report.md')
      expect(readFileSync(reportPath, 'utf8').trimEnd()).toBe(GOLDEN_REPORT.trimEnd())
      await page.screenshot({ path: path.join(EVIDENCE_DIR, 'T14-real-succeeded.png') })

      for (const [name, content] of Object.entries(SOURCE_FILES)) {
        expect(readFileSync(path.join(workspace, name), 'utf8')).toBe(content)
      }

      await expect(page.getByTestId('history-state')).toHaveCount(2)
      const firstHistory = page.getByTestId('history-state').last()
      await expect(firstHistory).toHaveAttribute('data-state', 'rejected')
      await firstHistory.click()
      await expect(state).toHaveAttribute('data-state', 'rejected')
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })
})