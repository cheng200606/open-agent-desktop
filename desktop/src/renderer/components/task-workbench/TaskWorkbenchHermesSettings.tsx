import { useEffect, useState } from 'react'

import { ipcApi } from '@renderer/ipc'
import type {
  TaskWorkbenchConfigInput,
  TaskWorkbenchConnectionTestInput,
  TaskWorkbenchConnectionTestResult,
  TaskWorkbenchInfo
} from '@shared/ipc/schemas/taskWorkbench'

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return String(error)
}

interface Props {
  readonly info: TaskWorkbenchInfo
  readonly busy: boolean
  readonly onSave: (input: TaskWorkbenchConfigInput) => Promise<TaskWorkbenchInfo>
  readonly onTest: (input: TaskWorkbenchConnectionTestInput) => Promise<TaskWorkbenchConnectionTestResult>
  readonly onRecheck: () => Promise<TaskWorkbenchInfo>
  readonly onInstallHermes: () => Promise<TaskWorkbenchInfo>
  readonly onError?: (message: string | null) => void
}

interface Draft {
  gatewayUrl: string
  model: string
  wslDistro: string
  wslWorkspaceRoot: string
  relayPythonPath: string
  apiKey: string
}

function draftFromInfo(info: TaskWorkbenchInfo): Draft {
  const config = info.config
  return {
    gatewayUrl: config?.gatewayUrl ?? 'http://127.0.0.1:8787/v1',
    model: config?.model ?? 'deepseek-v4.1-flash',
    wslDistro: config?.wslDistro ?? 'Ubuntu',
    wslWorkspaceRoot: config?.wslWorkspaceRoot ?? '/opt/openagent/work',
    relayPythonPath: config?.relayPythonPath ?? '',
    apiKey: ''
  }
}

export function TaskWorkbenchHermesSettings({
  info,
  busy,
  onSave,
  onTest,
  onRecheck,
  onInstallHermes,
  onError
}: Props) {
  const [draft, setDraft] = useState<Draft>(() => draftFromInfo(info))
  const [configBusy, setConfigBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<TaskWorkbenchConnectionTestResult | null>(null)
  const [installBusy, setInstallBusy] = useState(false)

  useEffect(() => {
    const next = draftFromInfo(info)
    setDraft((prev) => ({
      ...next,
      apiKey: prev.apiKey
    }))
  }, [info])

  const update = (key: keyof Draft, value: string) => {
    setDraft((prev) => ({ ...prev, [key]: value }))
  }

  const inputClass =
    'min-w-0 flex-1 rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground'
  const buttonClass = 'rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50'
  const disabled = busy || configBusy || installBusy

  const handleSave = async () => {
    setConfigBusy(true)
    setMessage(null)
    onError?.(null)
    try {
      const next = await onSave({
        gatewayUrl: draft.gatewayUrl.trim(),
        model: draft.model.trim(),
        wslDistro: draft.wslDistro.trim(),
        wslWorkspaceRoot: draft.wslWorkspaceRoot.trim(),
        relayPythonPath: draft.relayPythonPath.trim(),
        ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {})
      })
      setDraft((prev) => ({ ...prev, apiKey: '' }))
      setMessage(next.mode === 'hermes' ? '配置已保存，真实 Hermes 模式已就绪。' : next.reason)
      setTestResult(null)
    } catch (error) {
      setMessage(`保存失败：${errorMessage(error)}`)
    } finally {
      setConfigBusy(false)
    }
  }

  const handleTest = async () => {
    setConfigBusy(true)
    setMessage(null)
    setTestResult(null)
    try {
      const result = await onTest({
        gatewayUrl: draft.gatewayUrl.trim(),
        model: draft.model.trim(),
        wslDistro: draft.wslDistro.trim(),
        wslWorkspaceRoot: draft.wslWorkspaceRoot.trim(),
        relayPythonPath: draft.relayPythonPath.trim(),
        ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {})
      })
      setTestResult(result)
    } catch (error) {
      setMessage(`测试连接失败：${errorMessage(error)}`)
    } finally {
      setConfigBusy(false)
    }
  }

  const handleRecheck = async () => {
    setConfigBusy(true)
    setMessage(null)
    onError?.(null)
    try {
      const next = await onRecheck()
      setMessage(next.mode === 'hermes' ? '检测通过，真实 Hermes 模式已就绪。' : next.reason)
    } catch (error) {
      setMessage(`重新检测失败：${errorMessage(error)}`)
    } finally {
      setConfigBusy(false)
    }
  }

  const handleInstall = async () => {
    setInstallBusy(true)
    setMessage('已发起 Hermes 安装，请等待安装完成后点击“重新检测”。')
    onError?.(null)
    try {
      await ipcApi.request('binary.install_tool', { name: 'hermes' })
      const next = await onInstallHermes()
      setMessage(
        next.mode === 'hermes'
          ? 'Hermes 安装完成，真实模式已就绪。'
          : next.reason
      )
    } catch (error) {
      setMessage(`一键安装失败：${errorMessage(error)}`)
    } finally {
      setInstallBusy(false)
    }
  }

  const hermes = info.hermes
  const isolation = info.isolation
  const apiKeyPlaceholder =
    info.config?.apiKeySource === 'env'
      ? '当前使用环境变量 CS_TASK_WORKBENCH_API_KEY'
      : info.config?.hasApiKey
        ? '已安全保存（留空保持不变，填写则替换）'
        : '输入 API Key（可选；本地网关可留空）'

  return (
    <section
      className="flex flex-col gap-3 rounded-md border border-border bg-card p-3"
      aria-label="Hermes 连接配置"
      data-testid="tw-config">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-foreground">Hermes 连接配置</h2>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={buttonClass}
            onClick={() => void handleRecheck()}
            disabled={disabled}
            data-testid="tw-recheck-isolation">
            重新检测
          </button>
          <button
            type="button"
            className={buttonClass}
            onClick={() => void handleTest()}
            disabled={disabled}
            data-testid="tw-test-connection">
            测试连接
          </button>
          <button
            type="button"
            className={buttonClass}
            onClick={() => void handleSave()}
            disabled={disabled}
            data-testid="tw-save-config">
            {configBusy ? '处理中…' : '保存配置'}
          </button>
          {hermes && !hermes.wslReady ? (
            <button
              type="button"
              className={buttonClass}
              onClick={() => void handleInstall()}
              disabled={disabled}
              data-testid="tw-install-hermes">
              {installBusy ? '安装中…' : '一键安装 Hermes'}
            </button>
          ) : null}
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          网关地址（OpenAI 兼容，含 /v1）
          <input
            className={inputClass}
            data-testid="tw-gateway-url"
            value={draft.gatewayUrl}
            onChange={(event) => update('gatewayUrl', event.target.value)}
            disabled={disabled}
            placeholder="http://127.0.0.1:8787/v1"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          模型
          <input
            className={inputClass}
            data-testid="tw-model"
            value={draft.model}
            onChange={(event) => update('model', event.target.value)}
            disabled={disabled}
            placeholder="deepseek-v4.1-flash"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          API Key
          <input
            className={inputClass}
            data-testid="tw-api-key"
            type="password"
            value={draft.apiKey}
            onChange={(event) => update('apiKey', event.target.value)}
            disabled={disabled}
            placeholder={apiKeyPlaceholder}
            autoComplete="off"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          WSL 发行版
          <input
            className={inputClass}
            data-testid="tw-wsl-distro"
            value={draft.wslDistro}
            onChange={(event) => update('wslDistro', event.target.value)}
            disabled={disabled}
            placeholder="Ubuntu"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          WSL 任务沙箱根目录
          <input
            className={inputClass}
            data-testid="tw-wsl-root"
            value={draft.wslWorkspaceRoot}
            onChange={(event) => update('wslWorkspaceRoot', event.target.value)}
            disabled={disabled}
            placeholder="/opt/openagent/work"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Windows 中继 Python（可选）
          <input
            className={inputClass}
            data-testid="tw-relay-python"
            value={draft.relayPythonPath}
            onChange={(event) => update('relayPythonPath', event.target.value)}
            disabled={disabled}
            placeholder="自动检测 PATH 中的 python；可填绝对路径"
          />
        </label>
      </div>

      <div className="grid gap-1 text-xs text-muted-foreground">
        <p data-testid="tw-hermes-status">
          Hermes 检测：
          {hermes
            ? `${hermes.detected ? '已检测到' : '未检测到'}；WSL：${hermes.wslReady ? '就绪' : '未就绪'}（${hermes.wslDetail}）${
                hermes.windowsDetected ? `；Windows 本机：${hermes.windowsPath ?? '已安装'}` : ''
              }`
            : '尚在检测'}
        </p>
        <p data-testid="tw-isolation-status">
          隔离状态：
          {isolation
            ? `${isolation.status === 'passed' ? '已通过' : isolation.status === 'failed' ? '未通过' : '未检测'}（${isolation.backend} · ${isolation.message}）`
            : '尚在检测'}
        </p>
        {isolation && isolation.checks.length > 0 ? (
          <ul className="flex flex-wrap gap-x-3 gap-y-1">
            {isolation.checks.map((check) => (
              <li key={check.name} className={check.ok ? 'text-foreground' : 'text-error'}>
                {check.ok ? '✓' : '✗'} {check.detail ?? check.name}
              </li>
            ))}
          </ul>
        ) : null}
        {hermes && !hermes.wslReady ? (
          <p>
            WSL 内 Hermes 需安装在 /opt/openagent/hermes-src 与 /opt/openagent/hermes-site；一键安装按钮使用应用内
            Hermes 安装器，若仅完成 Windows 安装仍需按文档准备 WSL 环境。
          </p>
        ) : null}
      </div>

      {message ? (
        <p className="text-xs text-muted-foreground" data-testid="tw-config-message">
          {message}
        </p>
      ) : null}
      {testResult ? (
        <div className="flex flex-col gap-1 text-xs" data-testid="tw-test-result">
          <p className={testResult.ok ? 'text-foreground' : 'text-error'}>
            总体：{testResult.ok ? '连接测试通过' : '连接测试未通过'}
          </p>
          <p>
            网关直连：{testResult.gatewayOk ? '通过' : '失败'} · {testResult.gatewayMessage}
          </p>
          <p>
            WSL 沙箱链路：{testResult.sandboxOk ? '通过' : '失败'} · {testResult.sandboxMessage}
          </p>
          <p>
            中继 Python：{testResult.relayPythonOk ? '可用' : '不可用'}
            {testResult.relayPythonPath ? `（${testResult.relayPythonPath}）` : ''}
          </p>
        </div>
      ) : null}
    </section>
  )
}