import { mkdirSync } from 'node:fs'
import path from 'node:path'

import { revealGlobalSidebar, selectSidebarApp } from '../regression/helpers/navigation'
import { expect, test } from './fixtures/electron.fixture'
import { uiLocator } from './utils/uiLocator'

// Replay mode keeps task-workbench reachable without an external model gateway.
process.env.CS_TASK_WORKBENCH = '1'
process.env.CS_TASK_WORKBENCH_REPLAY = '1'

const EVIDENCE_DIR = path.resolve(__dirname, '../../../../handoff/evidence')
const SAMPLES_DIR = path.resolve(process.cwd(), '..', 'plugins', 'samples')

test('Local plugins: developer mode gate, JS/CLI tools, UI iframe bridge and theme overlay', async ({
  mainWindow: page
}) => {
  test.setTimeout(180_000)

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
  await page.getByTestId('tw-plugins-link').click()
  await expect(page.getByTestId('plugins-page')).toBeVisible({ timeout: 15_000 })

  // Developer mode defaults to off; risk notice is shown verbatim.
  await expect(page.getByTestId('plugins-risk')).toContainText('没有安全沙箱')
  await expect(page.getByTestId('plugins-dev-mode')).not.toBeChecked()
  await expect(page.getByTestId('plugins-install')).toBeDisabled()
  await expect(page.getByTestId('plugins-source-dir')).toBeDisabled()
  await expect(page.getByTestId('plugins-install-hint')).toBeVisible()

  await page.getByTestId('plugins-dev-mode').click()
  await expect(page.getByTestId('plugins-dev-mode')).toBeChecked()
  await expect(page.getByTestId('plugins-source-dir')).toBeEnabled()

  // JS tool plugin: install, enable, run tool.
  await page.getByTestId('plugins-source-dir').fill(path.join(SAMPLES_DIR, 'todo-stats'))
  await page.getByTestId('plugins-install').click()
  await expect(page.getByTestId('plugin-card-todo-stats')).toBeVisible()
  await page.getByTestId('plugin-toggle-todo-stats').click()
  await expect(page.getByTestId('plugin-status-todo-stats')).toHaveText('运行中')
  await page.getByTestId('plugin-input-todo-stats-count_todos').fill('{"text":"- [ ] a\\n- [x] b\\n- [ ] c"}')
  await page.getByTestId('plugin-run-todo-stats-count_todos').click()
  await expect(page.getByTestId('plugin-result-todo-stats')).toContainText('"open": 2')
  await expect(page.getByTestId('plugin-result-todo-stats')).toContainText('"done": 1')
  await page.getByTestId('plugin-logs-todo-stats').click()
  await expect(page.getByTestId('plugin-log-lines-todo-stats')).toContainText('插件已启动（js）')

  // CLI tool plugin: install, enable, run tool over JSON-RPC.
  await page.getByTestId('plugins-source-dir').fill(path.join(SAMPLES_DIR, 'cli-word-count'))
  await page.getByTestId('plugins-install').click()
  await expect(page.getByTestId('plugin-card-cli-word-count')).toBeVisible()
  await page.getByTestId('plugin-toggle-cli-word-count').click()
  await expect(page.getByTestId('plugin-status-cli-word-count')).toHaveText('运行中')
  await page.getByTestId('plugin-input-cli-word-count-word_count').fill('{"text":"hi\\n世界"}')
  await page.getByTestId('plugin-run-cli-word-count-word_count').click()
  await expect(page.getByTestId('plugin-result-cli-word-count')).toContainText('structuredContent')
  await expect(page.getByTestId('plugin-result-cli-word-count')).toContainText('"characters": 5')

  // UI plugin: sandboxed iframe + restricted postMessage bridge.
  await page.getByTestId('plugins-source-dir').fill(path.join(SAMPLES_DIR, 'notes-panel'))
  await page.getByTestId('plugins-install').click()
  await expect(page.getByTestId('plugin-card-notes-panel')).toBeVisible()
  await page.getByTestId('plugin-toggle-notes-panel').click()
  await expect(page.getByTestId('plugin-status-notes-panel')).toHaveText('运行中')
  // Enabling a UI plugin adds a dynamic sidebar shortcut; clicking it opens that panel.
  await revealGlobalSidebar(page)
  const notesSidebarButton = page.locator('#app-sidebar button[aria-label="便签面板"]')
  await expect(notesSidebarButton).toBeVisible()
  await notesSidebarButton.click()
  const uiFrame = page.getByTestId('plugin-ui-frame-notes-panel')
  await expect(uiFrame).toBeVisible()
  await expect(uiFrame).toHaveAttribute('sandbox', 'allow-scripts')
  const panelFrame = page.frameLocator('[data-testid="plugin-ui-frame-notes-panel"]')
  await panelFrame.locator('#note').fill('演示便签')
  await panelFrame.locator('#ping').click()
  await expect(panelFrame.locator('#status')).toContainText('桥接正常：notes-panel')

  // Theme plugin: overlay on top of app, click-through, removable without touching business DOM.
  await page.getByTestId('plugins-source-dir').fill(path.join(SAMPLES_DIR, 'aurora-theme'))
  await page.getByTestId('plugins-install').click()
  await expect(page.getByTestId('plugin-card-aurora-theme')).toBeVisible()
  await page.getByTestId('plugin-toggle-aurora-theme').click()
  await expect(page.getByTestId('plugin-status-aurora-theme')).toHaveText('运行中')
  const overlay = page.getByTestId('plugin-theme-overlay')
  await expect(overlay).toHaveAttribute('data-plugin-id', 'aurora-theme')
  await expect(overlay).toHaveCSS('pointer-events', 'none')

  mkdirSync(EVIDENCE_DIR, { recursive: true })
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'T18-plugins-page.png') })

  // Disable theme restores default UI; approval controls remain interactive under the overlay.
  await page.getByTestId('plugin-toggle-aurora-theme').click()
  await expect(page.getByTestId('plugin-theme-overlay')).toHaveCount(0)
  await expect(page.getByTestId('plugins-back-link')).toBeVisible()

  // Cursor theme: decorative follow layer receives coarse pointer coordinates through the overlay.
  await page.getByTestId('plugins-source-dir').fill(path.join(SAMPLES_DIR, 'scifi-cursor-theme'))
  await page.getByTestId('plugins-install').click()
  await expect(page.getByTestId('plugin-card-scifi-cursor-theme')).toBeVisible()
  await page.getByTestId('plugin-toggle-scifi-cursor-theme').click()
  await expect(page.getByTestId('plugin-theme-overlay')).toHaveAttribute('data-plugin-id', 'scifi-cursor-theme')
  await page.mouse.move(420, 320)
  const cursorFrame = page.frameLocator('[data-testid="plugin-theme-frame"]')
  await expect(cursorFrame.locator('#cursor')).toHaveClass(/visible/)
  await page.getByTestId('plugin-toggle-scifi-cursor-theme').click()
  await expect(page.getByTestId('plugin-theme-overlay')).toHaveCount(0)

  // Turning developer mode off stops and disables everything.
  await page.getByTestId('plugins-dev-mode').click()
  await expect(page.getByTestId('plugins-dev-mode')).not.toBeChecked()
  await expect(page.getByTestId('plugin-toggle-todo-stats')).toBeDisabled()
  await expect(page.getByTestId('plugin-status-todo-stats')).toHaveText('已停用')
  await expect(page.getByTestId('plugin-toggle-cli-word-count')).toBeDisabled()
  await expect(page.getByTestId('plugin-status-cli-word-count')).toHaveText('已停用')
  await expect(page.getByTestId('plugin-toggle-notes-panel')).toBeDisabled()
  await expect(page.getByTestId('plugin-status-notes-panel')).toHaveText('已停用')
  await expect(page.getByTestId('plugin-theme-overlay')).toHaveCount(0)
  await expect(notesSidebarButton).toHaveCount(0)

  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'T18-plugins-disabled.png') })
})