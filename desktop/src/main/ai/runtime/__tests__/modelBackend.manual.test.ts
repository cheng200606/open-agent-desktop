import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { DesktopAgentTaskService } from '@main/ai/runtime/agentTaskService'

const enabled = process.env.RUN_MODEL_BACKEND_E2E === '1'
const GATEWAY = process.env.WSL_E2E_GATEWAY ?? 'http://127.0.0.1:8787/v1'
const MODEL = process.env.WSL_E2E_MODEL ?? 'deepseek-v4.1-flash'

/**
 * Manual acceptance for the model-backed planner/executor. Point WSL_E2E_GATEWAY
 * at a local OpenAI-compatible endpoint with quota for ~3 short calls; a local
 * fake gateway also works (the model backend is validated here, not provider auth).
 * The model backend makes more calls than the Hermes path (plan + each step +
 * reflect), so a rate-limited gateway may finish FAILED with "HTTP 429" — that is
 * a quota condition, not a runtime defect; the retry/backoff is covered in unit tests.
 */
describe.skipIf(!enabled)('AgentRuntime model backend (manual)', () => {
  it('plans and executes a goal through the OpenAI-compatible gateway', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-agent-model-e2e-'))
    const service = new DesktopAgentTaskService({ baseDir: dir })
    try {
      const task = await service.start({
        goal: '用一句话说明什么是“待办事项”。只输出结论。',
        backend: 'model',
        gatewayUrl: GATEWAY,
        model: MODEL,
        maxAttempts: 2
      })
      expect(task.state).toBe('COMPLETED')
      expect((task.plan?.steps.length ?? 0) > 0).toBe(true)
      expect(task.plan?.steps.every((step) => step.status === 'completed')).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 180_000)
})
