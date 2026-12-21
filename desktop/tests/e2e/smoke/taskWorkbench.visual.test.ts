import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { Frame, Page } from '@playwright/test'

import { selectSidebarApp } from '../regression/helpers/navigation'
import { expect, test } from './fixtures/electron.fixture'
import { uiLocator } from './utils/uiLocator'

const enabled = process.env.RUN_TASK_VISUAL_E2E === '1'
if (enabled) {
  process.env.CS_TASK_WORKBENCH = '1'
  process.env.CS_TASK_WORKBENCH_REPLAY = '1'
}

const SAMPLES = path.resolve(process.cwd(), '..', 'plugins', 'samples')
const EVIDENCE_DIR = path.resolve(process.cwd(), '../handoff/evidence')
const THEMES = [
  'aurora-theme',
  'liquid-glass-theme',
  'soft-particles-theme',
  'retro-grain-theme',
  'scifi-cursor-theme'
] as const

interface FrameMetrics {
  frames: number
  fps: number
  p95Ms: number
  maxMs: number
}

async function installTheme(page: Page, id: string): Promise<void> {
  await page.getByTestId('tw-plugins-link').click()
  const devMode = page.getByTestId('plugins-dev-mode')
  await expect(devMode).toBeVisible()
  if (!(await devMode.isChecked())) await devMode.click()
  await page.getByTestId('plugins-source-dir').fill(path.join(SAMPLES, id))
  await page.getByTestId('plugins-install').click()
  await expect(page.getByTestId(`plugin-card-${id}`)).toBeVisible()
  await expect(page.getByTestId('plugins-error')).toHaveCount(0)
  const toggle = page.getByTestId(`plugin-toggle-${id}`)
  if ((await toggle.textContent()) === '启用') await toggle.click()
  await expect(toggle).toHaveText('停用')
}

async function showTaskWorkbench(page: Page): Promise<void> {
  const back = page.getByTestId('plugins-back-link')
  if (await back.isVisible().catch(() => false)) await back.click()
  if (
    !(await page
      .getByTestId('tw-page')
      .isVisible()
      .catch(() => false))
  ) {
    await selectSidebarApp(page, 'Task Workbench')
  }
  await expect(page.getByTestId('tw-page')).toBeVisible()
}

async function themeFrame(page: Page, id: string): Promise<Frame> {
  const overlay = page.getByTestId('plugin-theme-overlay')
  await expect(overlay).toHaveAttribute('data-plugin-id', id)
  await expect(overlay).toHaveCSS('pointer-events', 'none')
  const element = page.getByTestId('plugin-theme-frame')
  const handle = await element.elementHandle()
  const frame = await handle?.contentFrame()
  if (!frame) throw new Error(`Theme iframe ${id} has no frame`)
  return frame
}

async function measureFrames(frame: Frame, count = 60): Promise<FrameMetrics> {
  return frame.evaluate(async (frameCount) => {
    const deltas: number[] = []
    let previous = 0
    await new Promise<void>((resolve) => {
      const tick = (now: number) => {
        if (previous) deltas.push(now - previous)
        previous = now
        if (deltas.length >= frameCount) resolve()
        else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    const sorted = [...deltas].sort((a, b) => a - b)
    const elapsed = deltas.reduce((sum, value) => sum + value, 0)
    return {
      frames: deltas.length,
      fps: Math.round((deltas.length * 10_000) / elapsed) / 10,
      p95Ms: Math.round(sorted[Math.floor(sorted.length * 0.95)] * 10) / 10,
      maxMs: Math.round(Math.max(...deltas) * 10) / 10
    }
  }, count)
}

async function rendererMetrics(page: Page): Promise<Record<string, number>> {
  const session = await page.context().newCDPSession(page)
  try {
    await session.send('Performance.enable')
    await session.send('HeapProfiler.collectGarbage')
    const result = await session.send('Performance.getMetrics')
    return Object.fromEntries(
      result.metrics
        .filter((metric) =>
          ['JSHeapUsedSize', 'Nodes', 'Documents', 'Frames', 'LayoutCount', 'RecalcStyleCount'].includes(metric.name)
        )
        .map((metric) => [metric.name, metric.value])
    )
  } finally {
    await session.detach()
  }
}

async function assertResponsiveLayout(page: Page): Promise<void> {
  const layout = await page.evaluate(() => {
    const selectors: Record<string, string> = {
      page: '[data-testid="tw-page"]',
      review: '[data-testid="tw-review"]',
      approve: '[data-testid="approval-dialog"] [aria-label="批准写入"]',
      composer: '.oad-tw-composer'
    }
    const box = (name: string) => {
      const rect = document.querySelector(selectors[name])?.getBoundingClientRect()
      return rect ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width } : null
    }
    return {
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      documentWidth: document.documentElement.scrollWidth,
      page: box('page'),
      review: box('review'),
      approve: box('approve'),
      composer: box('composer')
    }
  })
  expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewportWidth + 1)
  for (const [name, box] of Object.entries(layout)) {
    if (!box || typeof box === 'number') continue
    expect(box.left, `${name} left edge`).toBeGreaterThanOrEqual(-1)
    expect(box.right, `${name} right edge`).toBeLessThanOrEqual(layout.viewportWidth + 1)
    expect(box.width, `${name} width`).toBeGreaterThan(0)
  }
  expect(layout.review).not.toBeNull()
  expect(layout.approve).not.toBeNull()
  expect(layout.composer).not.toBeNull()
}

test.describe('T19-T21 real workbench visual, theme and performance walkthrough', () => {
  test.skip(!enabled, 'Set RUN_TASK_VISUAL_E2E=1 to capture the real visual/performance matrix')

  test('keeps approval usable in light/dark, narrow layouts and every sample theme', async ({
    mainWindow: page,
    electronApp
  }, info) => {
    test.setTimeout(300_000)
    mkdirSync(EVIDENCE_DIR, { recursive: true })
    const report: Record<string, unknown> = { viewport: [], themes: {}, multiTheme: {}, renderer: {} }
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const capture = async (name: string) => {
      const target = path.join(EVIDENCE_DIR, `${name}.png`)
      await page.screenshot({ path: target, animations: 'disabled', timeout: 15_000 })
      await info.attach(`${name}.png`, { path: target, contentType: 'image/png' })
    }

    const languageSelect = page.locator('[data-onboarding-language-select]')
    await expect(uiLocator(page, 'chat.composer').or(languageSelect).filter({ visible: true }).first()).toBeVisible()
    if (await languageSelect.isVisible()) {
      await languageSelect.getByRole('combobox').click()
      await page.getByRole('option', { name: 'English', exact: false }).click()
      await page.getByRole('button', { name: 'Set up later', exact: true }).click()
    }
    await selectSidebarApp(page, 'Task Workbench')
    const workspace = mkdtempSync(path.join(tmpdir(), 'oad-visual-' + 'long-path-'.repeat(8)))
    try {
      writeFileSync(
        path.join(workspace, 'a.md'),
        '- [ ] Check invoice 842\n- [x] Archive 011\n- [ ] Review quote 317\n'
      )
      writeFileSync(
        path.join(workspace, 'b.md'),
        Array.from({ length: 80 }, (_, i) => `- [ ] Schedule demo ${625 + i}\n`).join('')
      )
      await page.getByTestId('tw-source-dir').fill(workspace)
      await page.getByTestId('tw-scan-dir').click()
      await expect(page.getByTestId('tw-input-summary')).toContainText('b.md')
      const memory = page.getByRole('button', { name: 'Local project memory' })
      const dialog = page.getByRole('dialog', { name: 'Local project memory' })
      await memory.click()
      const enabled = dialog.getByRole('checkbox').first()
      await expect(enabled).not.toBeChecked()
      await enabled.click()
      await expect(enabled).toBeChecked()
      const marker = 'Use project-specific checklist order'
      await dialog.locator('textarea').fill(marker)
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(dialog.getByText(marker, { exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await memory.click()
      await expect(dialog.getByText(marker, { exact: true })).toBeVisible()
      await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
      await dialog.getByRole('button', { name: 'Delete Permanently' }).click()
      await expect(dialog.getByText(marker, { exact: true })).toHaveCount(0)
      await enabled.click()
      await expect(enabled).not.toBeChecked()
      await expect(dialog.locator('textarea')).toHaveCount(0)
      await page.keyboard.press('Escape')
      report.memory = { saved: true, reopened: true, deleted: true, disabled: true }
      await page.getByLabel('任务内容').fill('列出所有未完成事项。')
      await page.getByTestId('task-send').click()
      await expect(page.getByTestId('approval-dialog')).toBeVisible({ timeout: 30_000 })
      await expect(page.getByTestId('approval-content')).toContainText('a.md: Check invoice 842')
      await expect(page.getByTestId('approval-content')).toContainText('b.md: Schedule demo 704')
      const history = page.getByTestId('tw-history-toggle')
      await history.click()
      await expect(page.getByTestId('task-history-pane')).toHaveCount(0)
      await history.click()
      await expect(page.getByTestId('task-history-pane')).toBeVisible()

      await page.setViewportSize({ width: 1440, height: 960 })
      await electronApp.evaluate(({ nativeTheme }) => {
        nativeTheme.themeSource = 'light'
      })
      await expect(page.locator('html')).not.toHaveClass(/(^|\s)dark(\s|$)/)
      await page.waitForTimeout(250)
      await assertResponsiveLayout(page)
      await capture('T15-T19-wide-light')
      ;(report.viewport as unknown[]).push({ mode: 'wide-light', width: 1440, height: 960 })
      report.renderer = { baselineLight: await rendererMetrics(page) }

      await page.setViewportSize({ width: 820, height: 900 })
      await page.waitForTimeout(250)
      await assertResponsiveLayout(page)
      const heading = page.getByTestId('approval-dialog').getByRole('heading', { level: 3 })
      await expect
        .poll(
          () =>
            heading.evaluate((title) => {
              const rect = title.getBoundingClientRect()
              return title.contains(document.elementFromPoint(rect.left + 4, rect.top + rect.height / 2))
            }),
          { message: 'Sticky actions must not obscure the approval destination' }
        )
        .toBe(true)
      await capture('T15-T20-narrow-light')
      ;(report.viewport as unknown[]).push({ mode: 'narrow-light', width: 820, height: 900 })

      await electronApp.evaluate(({ nativeTheme }) => {
        nativeTheme.themeSource = 'dark'
      })
      await expect(page.locator('html')).toHaveClass(/(^|\s)dark(\s|$)/)
      await page.waitForTimeout(250)
      await assertResponsiveLayout(page)
      await capture('T15-T20-narrow-dark')
      ;(report.viewport as unknown[]).push({ mode: 'narrow-dark', width: 820, height: 900 })

      for (const [index, id] of THEMES.entries()) {
        await installTheme(page, id)
        if (index > 0) {
          const previous = page.getByTestId(`plugin-toggle-${THEMES[index - 1]}`)
          await expect(previous).toHaveText('停用')
          await previous.click()
          await expect(previous).toHaveText('启用')
        }
        await showTaskWorkbench(page)
        const frame = await themeFrame(page, id)
        await page.waitForTimeout(500)
        await assertResponsiveLayout(page)
        await page.getByTestId('tw-review-toggle').click()
        await expect(page.getByTestId('approval-diff')).not.toBeVisible()
        await page.getByTestId('tw-review-toggle').click()
        await expect(page.getByTestId('approval-diff')).toBeVisible()

        await electronApp.evaluate(({ nativeTheme }) => {
          nativeTheme.themeSource = 'light'
        })
        await page.setViewportSize({ width: 1440, height: 960 })
        await page.waitForTimeout(200)
        await capture(`T15-T21-${id}-light`)
        const frameMetrics = await measureFrames(frame)
        expect(frameMetrics.fps, `${id} should remain responsive`).toBeGreaterThanOrEqual(30)
        expect(frameMetrics.p95Ms, `${id} p95 frame interval`).toBeLessThan(100)

        if (id === 'soft-particles-theme') {
          await page.emulateMedia({ reducedMotion: 'reduce' })
          const reducedFrames = await frame.evaluate(async () => {
            let calls = 0
            const original = window.requestAnimationFrame
            window.requestAnimationFrame = (callback: FrameRequestCallback) => {
              calls += 1
              return original.call(window, callback)
            }
            await new Promise((resolve) => setTimeout(resolve, 300))
            window.requestAnimationFrame = original
            return calls
          })
          expect(reducedFrames, 'reduced motion must not schedule an endless particle loop').toBe(0)
          await page.emulateMedia({ reducedMotion: 'no-preference' })
          const visibilityFrames = await frame.evaluate(async () => {
            let calls = 0
            const original = window.requestAnimationFrame
            window.requestAnimationFrame = (callback: FrameRequestCallback) => {
              calls += 1
              return original.call(window, callback)
            }
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
            document.dispatchEvent(new Event('visibilitychange'))
            await new Promise((resolve) => setTimeout(resolve, 300))
            const hiddenCalls = calls
            window.requestAnimationFrame = original
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
            document.dispatchEvent(new Event('visibilitychange'))
            return hiddenCalls
          })
          expect(visibilityFrames, 'hidden particle frame must stop requesting animation frames').toBe(0)
        }

        await electronApp.evaluate(({ nativeTheme }) => {
          nativeTheme.themeSource = 'dark'
        })
        await page.setViewportSize({ width: 820, height: 900 })
        await page.waitForTimeout(200)
        await assertResponsiveLayout(page)
        await capture(`T15-T21-${id}-dark-narrow`)
        ;(report.themes as Record<string, unknown>)[id] = {
          frames: frameMetrics,
          renderer: await rendererMetrics(page),
          reviewToggleClickThrough: true
        }
      }

      // The explicit product contract is one active overlay, even when several theme plugins are enabled.
      await page.getByTestId('tw-plugins-link').click()
      for (const id of THEMES) {
        const toggle = page.getByTestId(`plugin-toggle-${id}`)
        if ((await toggle.textContent()) === '启用') await toggle.click()
        await expect(toggle).toHaveText('停用')
      }
      await showTaskWorkbench(page)
      await expect(page.getByTestId('plugin-theme-frame')).toHaveCount(1)
      report.multiTheme = {
        enabled: THEMES,
        renderedOverlays: await page.getByTestId('plugin-theme-frame').count(),
        activePlugin: await page.getByTestId('plugin-theme-overlay').getAttribute('data-plugin-id')
      }
      await capture('T15-T21-multi-theme-single-overlay')

      await page.getByTestId('tw-plugins-link').click()
      for (const id of THEMES) {
        const toggle = page.getByTestId(`plugin-toggle-${id}`)
        await toggle.click()
        await expect(toggle).toHaveText('启用')
      }
      await showTaskWorkbench(page)
      await expect(page.getByTestId('plugin-theme-overlay')).toHaveCount(0)
      ;(report.renderer as Record<string, unknown>).afterDisable = await rendererMetrics(page)
      expect(errors).toEqual([])
      writeFileSync(path.join(EVIDENCE_DIR, 'T15-T21-performance.json'), JSON.stringify(report, null, 2))
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })
})
