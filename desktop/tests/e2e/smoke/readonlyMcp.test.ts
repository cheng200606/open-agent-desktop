import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

import type { McpServer } from '../../../src/shared/data/types/mcpServer'
import { createUniqueModelId } from '../../../src/shared/data/types/model'
import { startMockChatServer } from '../../helpers/http/mockChatServer'
import { selectSidebarApp } from '../regression/helpers/navigation'
import { expect, test } from './fixtures/electron.fixture'
import { uiLocator } from './utils/uiLocator'

test('imports the read-only stdio server and shows its real tool result in chat', async ({
  mainWindow: page
}, info) => {
  test.setTimeout(120_000)
  const config = execFileSync(process.execPath, [resolve('scripts/readonlyMcp/config.mjs')], { encoding: 'utf8' })
  const name = 'OpenAgent Readonly'
  const marker = 'OAD-M2-READONLY-MARKER-7F3A'
  const model = await startMockChatServer()
  const providerId = 'readonly-mcp-test'
  const openMcp = async () => {
    await selectSidebarApp(page, 'Extensions')
    await uiLocator(page, 'extensions.navigation').getByRole('button', { name: /^MCP\b/ }).click()
  }
  const readServer = async () => {
    const response = await page.evaluate(() =>
      window.api.dataApi.request({ id: 'readonly-list', method: 'GET', path: '/mcp-servers' })
    )
    expect(response.status).toBe(200)
    return (response.data as { items: McpServer[] }).items.find((item) => item.name === name)
  }
  let serverId: string | undefined
  try {
    await page.evaluate(() =>
      window.api.preference.setMultiple({
        'app.language': 'en-US',
        'app.onboarding.provider_setup.status': 'skipped',
        'app.privacy.data_collection.enabled': false,
        'topic.naming.enabled': false
      })
    )
    await page.reload()
    await openMcp()
    const content = uiLocator(page, 'extensions.view').filter({ visible: true })
    await content.getByRole('button', { name: 'Add', exact: true }).click()
    await page.getByText('Import from JSON', { exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Add custom MCP server', exact: true })
    await dialog.locator('[contenteditable="true"]').fill(config)
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(dialog).toBeHidden()
    const card = page.locator('[data-slot="mcp-server-row"]').filter({ hasText: name })
    await expect(page.getByText('Trust and connect imported MCP?', { exact: true })).toBeVisible()
    const row = await readServer()
    expect(row).toMatchObject({ type: 'stdio', isActive: false, isTrusted: false, command: process.execPath })
    serverId = row!.id
    const preview = [process.execPath, ...JSON.parse(config).mcpServers[name].args].join(' ')
    await expect(page.getByText(preview, { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Trust and Connect', exact: true }).click()
    await expect(card.getByRole('switch')).toBeChecked()
    await card.click()
    await expect(content.getByText('Connected', { exact: true })).toBeVisible({ timeout: 30_000 })
    await content.getByRole('radio', { name: 'Tools (1)', exact: true }).click()
    await expect(content.getByText('workbench_ping', { exact: true })).toBeVisible()
    expect(await readServer()).toMatchObject({ id: serverId, isActive: true, isTrusted: true })
    await expect(page.getByText('Server added successfully', { exact: true })).toBeHidden()
    await page.screenshot({ path: info.outputPath('T09b-connected.png'), animations: 'disabled' })

    // Only the model is scripted. The application executes the tool against the child process.
    const statuses = await page.evaluate(
      async ({ providerId, baseUrl, modelId, uniqueId, serverId, name }) => {
        const request = window.api.dataApi.request
        const provider = await request({
          id: 'readonly-provider',
          method: 'POST',
          path: '/providers',
          body: {
            providerId,
            name: 'Local MCP test',
            defaultChatEndpoint: 'openai-chat-completions',
            endpointConfigs: { 'openai-chat-completions': { baseUrl } },
            apiKeys: [{ id: 'mock', key: 'mock', isEnabled: true }]
          }
        })
        const enabled = await request({
          id: 'readonly-enable',
          method: 'PATCH',
          path: `/providers/${providerId}`,
          body: { isEnabled: true }
        })
        const models = await request({
          id: 'readonly-model',
          method: 'POST',
          path: '/models',
          body: [{ providerId, modelId, endpointTypes: ['openai-chat-completions'], capabilities: ['function-call'] }]
        })
        const assistant = await request({
          id: 'readonly-assistant',
          method: 'POST',
          path: '/assistants',
          body: { name, modelId: uniqueId, mcpServerIds: [serverId] }
        })
        return [provider.status, enabled.status, models.status, assistant.status]
      },
      {
        providerId,
        baseUrl: model.baseUrl,
        modelId: model.modelId,
        uniqueId: createUniqueModelId(providerId, model.modelId),
        serverId,
        name
      }
    )
    expect(statuses).toEqual([201, 200, 201, 201])
    await page.reload()
    await selectSidebarApp(page, 'Chat')
    const group = uiLocator(page, 'chat.group-header').filter({ hasText: name, visible: true }).first()
    await group.getByRole('button', { name: 'New Chat', exact: true }).press('Enter')
    const composer = uiLocator(page, 'chat.composer').filter({ visible: true }).first()
    await expect(composer.getByRole('button', { name: 'Selected models', exact: true })).toContainText(model.modelId)
    await composer.locator('[contenteditable="true"]').first().fill('Call workbench_ping and return the marker.')
    await composer.getByRole('button', { name: 'Send', exact: true }).click()
    const chat = await model.nextRequest(20_000)
    const tools = chat.body.tools as { function: { name: string } }[]
    const tool = tools.find(({ function: fn }) => fn.name.includes('__workbenchPing_'))
    expect(tool).toBeDefined()
    chat.completeToolCall({ id: 'call_readonly', name: tool!.function.name, arguments: {} })
    const followup = await model.nextRequest(20_000)
    const result = followup.body.messages.at(-1) as { role: string; content: string }
    expect(result.role).toBe('tool')
    expect(result.content).toBe(marker)
    followup.complete(result.content)
    await expect(uiLocator(page, 'chat.message').filter({ hasText: marker }).last()).toBeVisible()
    await page.screenshot({ path: info.outputPath('T09b-marker.png'), animations: 'disabled' })

    await openMcp()
    await card.click()
    await content.getByRole('switch').first().click()
    await expect(content.getByText('Disabled', { exact: true })).toBeVisible()
    await expect(content.getByRole('radio', { name: /^Tools/ })).toHaveCount(0)
    expect(await readServer()).toMatchObject({ id: serverId, isActive: false })
  } finally {
    await model.close()
    if (serverId)
      await page.evaluate((id) => window.api.ipcApi.request('mcp.server.remove', { serverId: id }), serverId)
  }
})
