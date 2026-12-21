import { once } from 'node:events'
import { createServer } from 'node:http'

import { selectSidebarApp } from '../regression/helpers/navigation'
import { closeElectronApp, expect, launchSmokeElectron, test } from './fixtures/electron.fixture'
import { uiLocator } from './utils/uiLocator'

process.env.CS_TASK_WORKBENCH_REPLAY = '1'

test('Agent tasks carry step results forward and cancel an in-flight model request', async ({ mainWindow: page }) => {
  test.setTimeout(90000)
  const bodies: string[] = []
  let disconnected = false
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    bodies.push(body)
    if (body.includes('hold-request')) {
      res.on('close', () => {
        disconnected = true
      })
      return
    }
    const content = [
      JSON.stringify({ steps: [{ title: 'Collect' }, { title: 'Summarize' }] }),
      'first-answer-721',
      'final-answer-339'
    ][bodies.length - 1]
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content } }] }))
  })
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('Missing port')
    const languageSelect = page.locator('[data-onboarding-language-select]')
    await expect(uiLocator(page, 'chat.composer').or(languageSelect).filter({ visible: true }).first()).toBeVisible()
    if (await languageSelect.isVisible()) {
      await languageSelect.getByRole('combobox').click()
      await page.getByRole('option', { name: 'English', exact: false }).click()
      await page.getByRole('button', { name: 'Set up later', exact: true }).click()
    }
    await selectSidebarApp(page, 'Task Workbench')
    const submit = async (goal: string) => {
      await page.getByTestId('agent-task-new').click()
      await page.getByTestId('agent-task-goal').fill(goal)
      await page.getByTestId('agent-task-backend').selectOption('model')
      await page.getByTestId('agent-task-gateway').fill('http://127.0.0.1:' + addr.port + '/v1')
      await page.getByTestId('agent-task-model').fill('fixture')
      await page.getByTestId('agent-task-submit').click()
      return page.getByTestId('agent-task-row').filter({ hasText: goal })
    }
    const first = await submit('synthetic-summary')
    await expect(first).toHaveAttribute('data-state', 'COMPLETED')
    await expect(page.getByTestId('agent-task-result')).toContainText('final-answer-339')
    expect(bodies[2]).toContain('first-answer-721')
    const second = await submit('hold-request')
    await expect.poll(() => bodies.length).toBe(4)
    await second.getByTestId('agent-task-cancel').click()
    await expect(second).toHaveAttribute('data-state', 'CANCELLED')
    await expect.poll(() => disconnected).toBe(true)
    await page.reload()
    await selectSidebarApp(page, 'Task Workbench')
    await expect(second).toHaveAttribute('data-state', 'CANCELLED')
    await first.getByTestId('agent-task-inspect').click()
    await expect(page.getByTestId('agent-task-result')).toContainText('final-answer-339')
    expect(bodies).toHaveLength(4)
  } finally {
    server.close()
    server.closeAllConnections()
  }
})

test('Interrupted model task waits for review after a real process restart and skips saved steps', async ({
  isolatedEnvironment
}) => {
  void isolatedEnvironment
  test.setTimeout(150000)
  const bodies: string[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    bodies.push(body)
    if (bodies.length === 3) return
    const content = [
      JSON.stringify({ steps: [{ title: 'Read' }, { title: 'Combine' }] }),
      'saved-answer-951',
      null,
      'resumed-answer-459'
    ][bodies.length - 1]
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content } }] }))
  })
  const env = { ...process.env, NODE_ENV: 'development' }
  Reflect.deleteProperty(env, 'ELECTRON_RENDERER_URL')
  const launch = () => launchSmokeElectron({ args: ['.'], env, timeout: 60000 })
  const open = async (app: Awaited<ReturnType<typeof launch>>) => {
    const main = () => app.windows().find((w) => w.url().includes('/windows/main/index.html'))
    await expect.poll(() => !!main(), { timeout: 60000 }).toBe(true)
    const page = main()!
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
    if (!(await page.getByTestId('tw-page').isVisible())) await selectSidebarApp(page, 'Task Workbench')
    return page
  }
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('Missing port')
    const url = 'http://127.0.0.1:' + addr.port + '/v1'
    const app = await launch()
    try {
      const page = await open(app)
      await page.getByTestId('agent-task-new').click()
      await page.getByTestId('agent-task-goal').fill('restart-check')
      await page.getByTestId('agent-task-backend').selectOption('model')
      await page.getByTestId('agent-task-gateway').fill(url)
      await page.getByTestId('agent-task-model').fill('fixture')
      await page.getByTestId('agent-task-submit').click()
      await expect.poll(() => bodies.length).toBe(3)
    } finally {
      await closeElectronApp(app)
    }
    const restarted = await launch()
    try {
      const page = await open(restarted)
      const row = page.getByTestId('agent-task-row').filter({ hasText: 'restart-check' })
      await expect(row).toHaveAttribute('data-state', 'PAUSED')
      await row.getByTestId('agent-task-resume').click()
      await page.getByTestId('agent-task-gateway').fill(url)
      const confirm = page.getByTestId('agent-task-confirm-resume')
      await expect(confirm).toBeDisabled()
      await expect(page.getByTestId('agent-task-confirm-step-step-1')).toHaveCount(0)
      expect(bodies).toHaveLength(3)
      await page.getByTestId('agent-task-confirm-step-step-2').check()
      await confirm.click()
      await expect(row).toHaveAttribute('data-state', 'COMPLETED')
      await expect(page.getByTestId('agent-task-result')).toContainText('resumed-answer-459')
      expect(bodies).toHaveLength(4)
      expect(bodies[3]).toContain('saved-answer-951')
    } finally {
      await closeElectronApp(restarted)
    }
  } finally {
    server.close()
    server.closeAllConnections()
  }
})
