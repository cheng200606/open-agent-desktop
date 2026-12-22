import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { buildTaskPrompt } from '@main/ai/taskWorkbench/taskWorkbenchService'
import { cleanupOrphanedSandboxes } from '@main/ai/taskWorkbench/wslHermesSandbox'
import { WslHermesTaskTransport } from '@main/ai/taskWorkbench/wslHermesTransport'

import { TaskAcpBridge } from '../acp/taskAcpBridge'
import { AgentRuntime } from '../agentRuntime'
import {
  createHermesExecutor,
  createHermesPlanner,
  HERMES_RUNTIME_OUTPUT_NAME,
  stageHermesInputs
} from '../hermesRuntimeAdapter'

const enabled = process.env.RUN_WSL_HERMES_AGENT_RUNTIME_E2E === '1'
const GATEWAY = process.env.WSL_E2E_GATEWAY ?? 'http://127.0.0.1:18541/v1'
const MODEL = process.env.WSL_E2E_MODEL ?? 'qwen2.5-7b'
const RELAY_PYTHON = path.resolve(process.cwd(), '..', '.m1', 'h314', 'Scripts', 'python.exe')

/**
 * Manual end-to-end acceptance for the Phase 2 generic AgentRuntime wired to
 * the real WSL Hermes ACP bridge. Gated behind RUN_WSL_HERMES_AGENT_RUNTIME_E2E=1
 * and only uses synthetic Markdown inputs.
 */
describe.skipIf(!enabled)('AgentRuntime <-> WSL Hermes real loop (manual)', () => {
  it('runs a real goal through the WSL Hermes bridge and completes the agent task', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-agent-hermes-e2e-'))
    const profileDir = path.join(root, 'profile')
    const cwd = path.join(root, 'cwd')
    const inputsDir = path.join(cwd, 'inputs')
    fs.mkdirSync(inputsDir, { recursive: true })
    fs.mkdirSync(profileDir, { recursive: true })
    fs.writeFileSync(
      path.join(inputsDir, 'a.md'),
      '- [ ] Check invoice 842\n- [x] Archive 011\n- [ ] Review quote 317\n'
    )
    fs.writeFileSync(path.join(inputsDir, 'b.md'), '- [ ] Schedule demo 625\n')
    expect(stageHermesInputs(cwd)).toEqual(['a.md', 'b.md'])

    const settings = {
      gatewayUrl: GATEWAY,
      model: MODEL,
      wslDistro: 'Ubuntu',
      wslWorkspaceRoot: '/opt/openagent/work',
      relayPythonPath: RELAY_PYTHON,
      apiKey: '',
      apiKeySource: 'none' as const
    }
    const transport = new WslHermesTaskTransport({
      resolveSettings: () => settings,
      profileDir,
      env: process.env
    })
    const bridge = new TaskAcpBridge({ transport, cancelGraceMs: 3_000, turnTimeoutMs: 150_000 })

    const runtime = new AgentRuntime({
      planner: createHermesPlanner(),
      executor: createHermesExecutor({
        bridge,
        model: MODEL,
        cwd,
        projectId: 'agent-runtime-e2e',
        buildPrompt: (goal) =>
          buildTaskPrompt({ userPrompt: goal, inputNames: ['a.md', 'b.md'], outputName: HERMES_RUNTIME_OUTPUT_NAME })
      }),
      maxAttempts: 2
    })
    try {
      const result = await runtime.run('列出所有未完成事项，写入 ' + HERMES_RUNTIME_OUTPUT_NAME)
      expect(result.succeeded).toBe(true)
      expect(result.task.state).toBe('COMPLETED')
      expect(result.task.plan?.steps[0]?.status).toBe('completed')
    } finally {
      await bridge.reclaimAll().catch(() => undefined)
      await cleanupOrphanedSandboxes({
        wslDistro: 'Ubuntu',
        wslWorkspaceRoot: '/opt/openagent/work',
        profileDir
      }).catch(() => undefined)
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
  }, 240_000)
})
