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
const EVIDENCE_PREFIX = process.env.WSL_E2E_EVIDENCE_PREFIX ?? 'T14-real'
const THREE_ROUNDS = process.env.WSL_E2E_THREE_ROUNDS === '1'
const CHECK_PLUGIN = process.env.WSL_E2E_REVOKE_PLUGIN === '1'
const EVIDENCE_SCREENSHOT = { animations: 'disabled' as const, timeout: 10_000 }

test.describe('real Hermes task workbench', () => {
  test.skip(!enabled, 'Set RUN_WSL_HERMES_E2E=1 with a live gateway to run the real Hermes Electron e2e')
  test('configures Hermes, rejects once, approves once and validates report.md', async ({ mainWindow: page }, info) => {
    test.setTimeout(360_000)
    const workspace = mkdtempSync(path.join(tmpdir(), 'oad-tw-real-'))
    const plugin = CHECK_PLUGIN ? mkdtempSync(path.join(tmpdir(), 'oad-tool-')) : undefined
    for (const [name, content] of Object.entries(SOURCE_FILES)) {
      writeFileSync(path.join(workspace, name), content, 'utf8')
    }
    mkdirSync(EVIDENCE_DIR, { recursive: true })
    const lifecycle: string[] = []
    page.on('crash', () => lifecycle.push('renderer crash'))
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) lifecycle.push(`navigated: ${frame.url()}`)
    })
    page.on('pageerror', (error) => lifecycle.push(`page error: ${error.message}`))
    page.on('console', (message) => {
      if (message.type() === 'error') lifecycle.push(`console error: ${message.text()}`)
    })
    const captureEvidence = async (name: string) => {
      try {
        await page.screenshot({ ...EVIDENCE_SCREENSHOT, path: path.join(EVIDENCE_DIR, name) })
      } catch (error) {
        lifecycle.push(`evidence screenshot failed: ${name}`)
        if (process.env.WSL_E2E_REQUIRE_EVIDENCE === '1') throw error
        console.warn(`Could not save optional task workbench evidence ${name}`, error)
      }
    }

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
      await page.evaluate(() => {
        ;(window as Window & { __oadRealE2EMarker?: boolean }).__oadRealE2EMarker = true
      })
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
      await captureEvidence(`${EVIDENCE_PREFIX}-config.png`)

      await page.getByTestId('tw-save-config').click()
      await expect(page.getByTestId('tw-config-message')).toContainText('真实 Hermes 模式已就绪', { timeout: 60_000 })
      await expect(banner).toHaveAttribute('data-mode', 'hermes')
      await expect(page.getByTestId('tw-isolation-status')).toContainText('已通过')

      const toggle = page.getByTestId('plugin-toggle-acceptance')
      const logs = page.getByTestId('plugin-log-lines-acceptance')
      const openLogs = async () => {
        await page.getByTestId('tw-plugins-link').click()
        await page.getByTestId('plugin-logs-acceptance').click()
        await expect(logs).toContainText('MARKER_INVOKED')
      }
      if (plugin) {
        writeFileSync(
          path.join(plugin, 'openagent-plugin.json'),
          JSON.stringify({
            schemaVersion: 1,
            id: 'acceptance',
            name: 'Hermes acceptance fixture',
            version: '1.0.0',
            kind: 'tool',
            runtime: 'js',
            entry: 'index.mjs',
            tools: [
              {
                name: 'marker',
                description: 'Returns a fixed marker for the Hermes MCP integration check',
                taskCallable: true,
                readOnly: true,
                inputSchema: { type: 'object', properties: {}, additionalProperties: false }
              }
            ]
          })
        )
        writeFileSync(
          path.join(plugin, 'index.mjs'),
          `let log
          export function activate(ctx){log=ctx.log}
          export const tools={marker(){log('MARKER_INVOKED');return {marker:'OK'}}}`
        )
        await page.getByTestId('tw-plugins-link').click()
        await page.getByTestId('plugins-dev-mode').click()
        await page.getByTestId('plugins-source-dir').fill(plugin)
        await page.getByTestId('plugins-install').click()
        await toggle.click()
        await expect(page.getByTestId('plugin-status-acceptance')).toHaveText('运行中')
        await page.getByTestId('plugins-back-link').click()
      }

      await page.getByTestId('tw-source-dir').fill(workspace)
      await page.getByTestId('tw-scan-dir').click()
      await expect(page.getByTestId('tw-input-summary')).toContainText('a.md')
      await expect(page.getByTestId('tw-input-summary')).toContainText('b.md')

      const composer = page.getByLabel('任务内容')
      const memory = page.getByRole('button', { name: 'Local project memory' })
      const notes = page.getByRole('dialog', { name: 'Local project memory' })
      const capture = notes.getByRole('checkbox', { name: /generic report template/ })
      const insert = notes.getByRole('button', { name: 'Insert into prompt' })
      await memory.click()
      await notes.getByRole('checkbox').first().click()
      await capture.click()
      await expect(capture).toBeChecked()
      await page.keyboard.press('Escape')
      const send = page.getByTestId('task-send')
      const state = page.getByTestId('task-state')
      const reportPath = path.join(workspace, 'report.md')
      const waitForApproval = async () => {
        const pageError = page.getByTestId('tw-page-error')
        const failedState = page.locator(
          '[data-testid="task-state"][data-state="failed"], [data-testid="task-state"][data-state="interrupted"]'
        )
        try {
          await expect
            .poll(
              async () => {
                if (await dialog.isVisible()) return 'approval'
                if (await failedState.isVisible()) throw new Error('Real Hermes reached a failed/interrupted state')
                if (await pageError.isVisible()) throw new Error(`Task page error: ${await pageError.textContent()}`)
                if (!(await page.getByTestId('tw-page').isVisible())) {
                  throw new Error('Real Hermes left the task page before approval')
                }
                return 'waiting'
              },
              { timeout: 180_000 }
            )
            .toBe('approval')
        } catch (error) {
          await info.attach('real-approval-wait.json', {
            body: JSON.stringify(
              {
                url: page.url(),
                state: await state.getAttribute('data-state').catch(() => null),
                pageErrors: await pageError.allTextContents().catch(() => []),
                rendererSurvived: await page
                  .evaluate(() => (window as Window & { __oadRealE2EMarker?: boolean }).__oadRealE2EMarker === true)
                  .catch(() => false),
                lifecycle,
                body: (
                  await page
                    .locator('body')
                    .innerText()
                    .catch(() => '')
                ).slice(-5000)
              },
              null,
              2
            ),
            contentType: 'application/json'
          })
          await page.screenshot({ path: info.outputPath('T14-real-wait-failure.png') }).catch(() => undefined)
          throw error
        }
        if (!(await dialog.isVisible())) {
          throw new Error(
            `Real Hermes stopped before approval: state=${await state.getAttribute('data-state')}; errors=${(await pageError.allTextContents()).join(' | ')}`
          )
        }
      }

      // Round 1: real Hermes generates the draft; reject writes nothing to the real directory.
      const probe = plugin
        ? '请先查找只读 MCP 工具 openagent_acceptance_marker，如可用，必须用空参数调用一次，不要把结果写进报告。若不可用直接继续。'
        : ''
      await composer.fill(probe + '列出所有未完成事项。')
      await send.click()
      const dialog = page.getByTestId('approval-dialog')
      await waitForApproval()
      await expect(state).toHaveAttribute('data-state', 'awaitingApproval')
      await expect(dialog.getByTestId('approval-content')).toContainText('a.md: Check invoice 842')
      await expect(dialog.getByTestId('approval-content')).toContainText('b.md: Schedule demo 625')
      expect(existsSync(reportPath)).toBe(false)
      await captureEvidence(`${EVIDENCE_PREFIX}-approval.png`)
      await dialog.getByRole('button', { name: '拒绝写入' }).click()
      await expect(state).toHaveAttribute('data-state', 'rejected', { timeout: 20_000 })
      expect(existsSync(reportPath)).toBe(false)
      await memory.click()
      await expect(capture).toBeChecked()
      await expect(insert).toHaveCount(0)
      await page.keyboard.press('Escape')
      if (plugin) {
        await openLogs()
        await toggle.click()
        await expect(page.getByTestId('plugin-status-acceptance')).toHaveText('已停用')
        await captureEvidence(`${EVIDENCE_PREFIX}-revoked.png`)
        await page.getByTestId('plugins-back-link').click()
        await page.getByTestId('tw-source-dir').fill(workspace)
        await page.getByTestId('tw-scan-dir').click()
        await expect(page.getByTestId('tw-input-summary')).toContainText('b.md')
      }

      // Round 2: approve writes the validated report and keeps the inputs unchanged.
      await composer.fill(probe + '再列一次未完成事项。')
      await send.click()
      await waitForApproval()
      await dialog.getByRole('button', { name: '批准写入' }).click()
      await expect(state).toHaveAttribute('data-state', 'succeeded', { timeout: 20_000 })
      await expect(page.getByTestId('tw-page-error')).toHaveCount(0)
      await expect(page.getByTestId('task-artifact')).toBeVisible({ timeout: 10_000 })
      await expect(page.getByTestId('artifact-name')).toHaveText('report.md')
      expect(readFileSync(reportPath, 'utf8').trimEnd()).toBe(GOLDEN_REPORT.trimEnd())
      await captureEvidence(`${EVIDENCE_PREFIX}-succeeded.png`)
      await memory.click()
      await expect(insert).toBeEnabled()
      const active = notes.getByRole('article').getByRole('checkbox')
      await active.click()
      await expect(insert).toBeDisabled()
      await active.click()
      await expect(insert).toBeEnabled()
      await captureEvidence(`${EVIDENCE_PREFIX}-template.png`)
      await insert.click()
      await expect(composer).toHaveValue(/Markdown.*report\.md/)
      await expect(state).toHaveAttribute('data-state', 'succeeded')

      if (THREE_ROUNDS) {
        // Round 3: an existing validated output must be read in full before replacement.
        await composer.fill('最后核对一次，保持报告内容与未完成事项一致。')
        await send.click()
        await waitForApproval()
        await expect(dialog.getByTestId('approval-content')).toContainText('a.md: Check invoice 842')
        await dialog.getByRole('button', { name: '批准写入' }).click()
        await expect(state).toHaveAttribute('data-state', 'succeeded', { timeout: 20_000 })
        expect(readFileSync(reportPath, 'utf8').trimEnd()).toBe(GOLDEN_REPORT.trimEnd())
        await captureEvidence(`${EVIDENCE_PREFIX}-third-succeeded.png`)
        await memory.click()
        await expect(capture).toBeChecked()
        await expect(insert).toHaveCount(1)
        await page.keyboard.press('Escape')
      }

      for (const [name, content] of Object.entries(SOURCE_FILES)) {
        expect(readFileSync(path.join(workspace, name), 'utf8')).toBe(content)
      }

      await expect(page.getByTestId('history-state')).toHaveCount(THREE_ROUNDS ? 3 : 2)
      const firstHistory = page.getByTestId('history-state').last()
      await expect(firstHistory).toHaveAttribute('data-state', 'rejected')
      await firstHistory.click()
      await expect(state).toHaveAttribute('data-state', 'rejected')
      if (plugin) {
        await openLogs()
        expect((await logs.innerText()).match(/MARKER_INVOKED/g)).toHaveLength(1)
        await expect(toggle).toHaveText('启用')
      }
    } finally {
      if (plugin) rmSync(plugin, { recursive: true, force: true })
      rmSync(workspace, { recursive: true, force: true })
    }
  })
})
