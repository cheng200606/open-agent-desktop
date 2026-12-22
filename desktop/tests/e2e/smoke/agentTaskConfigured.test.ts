import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'

import { createUniqueModelId } from '../../../src/shared/data/types/model'
import { LATEST_PRIVACY_POLICY_VERSION } from '../../../src/shared/utils/constants'
import { selectSidebarApp } from '../regression/helpers/navigation'
import { expect, test } from './fixtures/electron.fixture'

process.env.CS_TASK_WORKBENCH_REPLAY = '1'

test('A configured agent model uses stored credentials without persisting them in task history', async ({
  mainWindow: page
}) => {
  test.setTimeout(90000)
  const key = randomUUID()
  const providerId = 'task-fixture'
  const modelId = 'mock-text'
  const goal = 'Summarize fixture 904'
  const answer = 'Verified summary 904'
  const calls: { authenticated: boolean; model: string; hasGoal: boolean; tools: number }[] = []
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404).end()
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const body = Buffer.concat(chunks).toString()
    const { model, tools } = JSON.parse(body)
    calls.push({
      authenticated: req.headers.authorization === 'Bearer ' + key,
      model,
      hasGoal: body.includes(goal),
      tools: tools?.length ?? 0
    })
    const content = calls.length === 1 ? JSON.stringify({ steps: [{ title: 'Summarize' }] }) : answer
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        id: 'chatcmpl-' + calls.length,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 }
      })
    )
  })
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing provider address')
    const baseUrl = 'http://127.0.0.1:' + address.port + '/v1'
    const statuses = await page.evaluate(
      async ({ version, providerId, modelId, key, baseUrl }) => {
        await window.api.preference.set('app.privacy.policy_version', version)
        await window.api.preference.set('app.onboarding.provider_setup.status', 'skipped')
        await window.api.preference.set('app.language', 'en-US')
        await window.api.preference.set('topic.naming.enabled', false)
        await window.api.preference.set('agent.input.suggestions.enabled', false)
        const created = await window.api.dataApi.request({
          id: 'create-fixture',
          method: 'POST',
          path: '/providers',
          body: {
            providerId,
            name: providerId,
            defaultChatEndpoint: 'openai-chat-completions',
            endpointConfigs: { 'openai-chat-completions': { baseUrl } },
            apiKeys: [{ id: 'fixture-key', key, isEnabled: true }]
          }
        })
        const enabled = await window.api.dataApi.request({
          id: 'enable-fixture',
          method: 'PATCH',
          path: '/providers/' + providerId,
          body: { isEnabled: true }
        })
        const models = await window.api.dataApi.request({
          id: 'fixture-model',
          method: 'POST',
          path: '/models',
          body: [{ providerId, modelId, name: modelId, capabilities: [], endpointTypes: ['openai-chat-completions'] }]
        })
        return [created.status, enabled.status, models.status]
      },
      { version: LATEST_PRIVACY_POLICY_VERSION, providerId, modelId, key, baseUrl }
    )
    expect(statuses).toEqual([201, 200, 201])
    await page.reload()
    await selectSidebarApp(page, 'Task Workbench')
    await page.getByTestId('agent-task-new').click()
    await page.getByTestId('agent-task-goal').fill(goal)
    await page.getByTestId('agent-task-backend').selectOption('model')
    const id = createUniqueModelId(providerId, modelId)
    await page.getByTestId('agent-task-configured-model').selectOption(id)
    await expect(page.getByTestId('agent-task-gateway')).toHaveCount(0)
    await page.getByTestId('agent-task-submit').click()
    const row = page.getByTestId('agent-task-row').filter({ hasText: goal })
    await expect(row).toHaveAttribute('data-state', 'COMPLETED', { timeout: 15000 })
    await expect(page.getByTestId('agent-task-result')).toContainText(answer)
    expect(calls).toEqual(Array(2).fill({ authenticated: true, model: modelId, hasGoal: true, tools: 0 }))
    const profile = process.env.CS_DEV_PROFILE_ROOT
    if (!profile) throw new Error('No isolated profile')
    const tasks = join(profile, 'userData', 'AgentRuntime', 'tasks')
    const folders = (await readdir(tasks)).filter((name) => name.startsWith('agent-'))
    expect(folders).toHaveLength(1)
    const folder = join(tasks, folders[0])
    const snapshot = JSON.parse(await readFile(join(folder, 'task.json'), 'utf8'))
    expect(snapshot).toMatchObject({ providerId, model: id, goal, state: 'COMPLETED', result: answer })
    for (const name of await readdir(folder)) {
      const text = await readFile(join(folder, name), 'utf8')
      expect(text.includes(key) || text.includes(baseUrl)).toBe(false)
    }
  } finally {
    server.close()
    server.closeAllConnections()
  }
})
