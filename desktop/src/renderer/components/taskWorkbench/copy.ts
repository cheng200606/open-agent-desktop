/**
 * T04 Task Workbench presentation helpers and Chinese copy constants.
 *
 * NOTE: user-facing copy is kept as inline zh-CN constants on purpose. Moving it to i18next
 * would require adding keys to every locale (en-us/zh-cn/...) and this workbench is a zh-CN
 * Windows v0.1 surface; T04 deliberately avoids touching shared locale files.
 */
import { isTerminalTaskState } from '@shared/ai/taskWorkbench'
import type {
  TaskErrorCode,
  TaskEvent,
  TaskFailureCode,
  TaskRecord,
  TaskRuntimeId,
  TaskState
} from '@shared/ai/taskWorkbench'

export type TaskTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

export const RUNTIME_LABELS: Record<TaskRuntimeId, string> = {
  hermes: 'Hermes',
  dsh: 'DeepSeek Harness'
}

/** Data-flow disclosure shown next to the runtime/model picker. */
export const TASK_DATA_DESTINATION_NOTICE = '经本机网关转发到外部模型服务'

export const TASK_STATE_LABELS: Record<TaskState, string> = {
  queued: '排队中',
  preparing: '准备中',
  running: '执行中',
  validating: '校验中',
  awaitingApproval: '等待审批',
  committing: '写入中',
  cancelling: '正在停止',
  succeeded: '已完成',
  failed: '失败',
  rejected: '已拒绝',
  cancelled: '已取消',
  interrupted: '已中断'
}

export const TASK_STATE_HINTS: Record<TaskState, string> = {
  queued: '任务已创建，等待执行器空闲。',
  preparing: '正在准备执行器会话与工作区。',
  running: '执行器正在处理任务。',
  validating: '正在独立校验报告内容。',
  awaitingApproval: '任务已生成候选内容，等待你批准后才会写入文件。',
  committing: '正在把已批准的内容写入目标文件。',
  cancelling: '正在停止任务，等待执行器退出。',
  succeeded: '任务已完成，报告已写入并通过校验。',
  failed: '任务失败，请核对失败原因与目标文件状态。',
  rejected: '你已拒绝本次写入，目标文件未被修改。',
  cancelled: '任务已取消，未写入任何文件。',
  interrupted: '任务被中断（应用退出或进程异常），请先核对磁盘状态。'
}

/**
 * Terminal states get distinct tones so failure, rejection, cancellation and interruption
 * never look the same at a glance: failed=danger, rejected/interrupted=warning, cancelled=neutral.
 */
export function taskStateTone(state: TaskState): TaskTone {
  switch (state) {
    case 'succeeded':
      return 'success'
    case 'failed':
      return 'danger'
    case 'rejected':
    case 'interrupted':
    case 'awaitingApproval':
      return 'warning'
    case 'cancelled':
      return 'neutral'
    case 'preparing':
    case 'running':
    case 'validating':
    case 'committing':
    case 'cancelling':
      return 'info'
    case 'queued':
    default:
      return 'neutral'
  }
}

export interface TaskErrorCopy {
  readonly title: string
  readonly hint: string
}

/** Readable cause + actionable recovery hint for every TaskFailureCode. */
export const TASK_ERROR_COPY: Record<TaskErrorCode, TaskErrorCopy> = {
  gateway_offline: {
    title: '本机网关未连接',
    hint: '启动本机网关并确认端口可访问后，重新发送任务。'
  },
  upstream_rejected: {
    title: '上游模型服务拒绝了请求',
    hint: '检查模型名称、账户额度或网关配置后重试。'
  },
  context_window_insufficient: {
    title: '输入超出模型上下文窗口',
    hint: '减少本次包含的来源文件数量，或拆分任务后再试。'
  },
  start_timeout: {
    title: '执行器启动超时',
    hint: '确认运行时已安装且能启动（可先运行工具链自检），再重新发送任务。'
  },
  runtime_unavailable: {
    title: '所选运行时不可用',
    hint: '在设置中检查运行时安装状态，或切换到其他可用运行时后重试。'
  },
  isolation_unverified: {
    title: '无法确认工作区隔离',
    hint: '在隔离能力验证通过前，请勿将任务指向真实工作区，仅使用测试工作区。'
  },
  validation_failed: {
    title: '报告未通过校验',
    hint: '查看事件时间线中的校验问题，确认来源清单后重新发送任务。'
  },
  approval_rejected: {
    title: '写入已被拒绝',
    hint: '目标文件未发生改动。如需继续，请重新发送任务并在审批时批准。'
  },
  approval_stale: {
    title: '审批已失效',
    hint: '目标文件、候选内容或输入在审批期间发生变化，请重新发送任务并基于最新内容审批。'
  },
  approval_replayed: {
    title: '检测到重复的审批请求',
    hint: '该审批已被处理过，已忽略重复请求；如需继续请重新发送任务。'
  },
  target_changed: {
    title: '目标文件在审批后发生变化',
    hint: '重新发送任务以读取最新的目标文件，再次核对差异后审批。'
  },
  candidate_changed: {
    title: '拟写入内容与审批时不一致',
    hint: '内容发生变化后需要重新审批，请重新发送任务并核对新差异。'
  },
  input_changed: {
    title: '来源文件在任务期间发生变化',
    hint: '重新发送任务以读取最新的来源文件内容。'
  },
  write_failed: {
    title: '写入目标文件失败',
    hint: '检查目标目录是否可写、文件是否被占用后重试。'
  },
  disk_full: {
    title: '磁盘空间不足',
    hint: '清理目标磁盘空间后重新发送任务。'
  },
  timeout: {
    title: '任务执行超时',
    hint: '检查网关与网络连接后重试，或缩小任务范围。'
  },
  process_exited: {
    title: '执行器进程意外退出',
    hint: '确认运行时仍可用后重试；该任务未写入任何文件。'
  },
  cancelled_by_user: {
    title: '任务已由用户取消',
    hint: '没有写入或提交任何更改，可随时重新发送任务。'
  },
  mcp_disconnected: {
    title: 'MCP 服务连接已断开',
    hint: '重新连接 MCP 服务后重试。'
  },
  mcp_unauthorized: {
    title: 'MCP 服务未授权',
    hint: '在设置中重新授权该 MCP 服务后重试。'
  },
  unsupported_format: {
    title: '不支持的文件格式',
    hint: '当前仅支持 UTF-8 Markdown 报告（.md），请调整输出格式后重试。'
  },
  internal_error: {
    title: '内部错误',
    hint: '重试一次；若仍失败，请导出日志摘要反馈问题。'
  }
}

export function errorCopyFor(code: TaskFailureCode): TaskErrorCopy {
  return TASK_ERROR_COPY[code] ?? { title: code, hint: '请重试；若仍失败，请查看日志摘要。' }
}

export const TASK_FAILURE_CODES: readonly TaskFailureCode[] = [
  'gateway_offline',
  'upstream_rejected',
  'context_window_insufficient',
  'start_timeout',
  'runtime_unavailable',
  'isolation_unverified',
  'validation_failed',
  'approval_rejected',
  'approval_stale',
  'approval_replayed',
  'target_changed',
  'candidate_changed',
  'input_changed',
  'write_failed',
  'disk_full',
  'timeout',
  'process_exited',
  'cancelled_by_user',
  'mcp_disconnected',
  'mcp_unauthorized',
  'unsupported_format',
  'internal_error'
]

export type TaskTimelineCategory =
  | 'task'
  | 'state'
  | 'runtime'
  | 'tool'
  | 'validation'
  | 'approval'
  | 'commit'
  | 'artifact'
  | 'error'

export interface TaskTimelineEntry {
  readonly seq: number
  readonly eventId: string
  readonly type: TaskEvent['type']
  readonly timestamp: string
  readonly category: TaskTimelineCategory
  readonly label: string
  readonly summary: string
  readonly tone: TaskTone
}

const RUNTIME_KIND_LABELS: Record<'session' | 'message' | 'thinking' | 'status', string> = {
  session: '会话',
  message: '消息',
  thinking: '思考',
  status: '状态'
}

const TOOL_STATUS_LABELS: Record<'started' | 'completed' | 'denied', string> = {
  started: '开始',
  completed: '完成',
  denied: '拒绝'
}

export function describeTaskEvent(event: TaskEvent): TaskTimelineEntry {
  const base = {
    seq: event.seq,
    eventId: event.eventId,
    type: event.type,
    timestamp: event.timestamp
  }
  switch (event.type) {
    case 'task.created': {
      const { runtime, model } = event.payload
      return {
        ...base,
        category: 'task',
        label: '任务',
        summary: `任务已创建（运行时 ${RUNTIME_LABELS[runtime] ?? runtime}，模型 ${model}）`,
        tone: 'neutral'
      }
    }
    case 'state.changed': {
      const { from, to, reason } = event.payload
      const retry = from === 'validating' && to === 'running'
      const parts = [`${TASK_STATE_LABELS[from]} → ${TASK_STATE_LABELS[to]}`]
      if (retry) parts.push('根据校验问题自动修正重试')
      if (reason) parts.push(`原因：${reason}`)
      const tone: TaskTone =
        to === 'failed'
          ? 'danger'
          : to === 'succeeded'
            ? 'success'
            : to === 'awaitingApproval' || to === 'cancelling' || to === 'rejected' || to === 'interrupted'
              ? 'warning'
              : 'info'
      return { ...base, category: 'state', label: '状态', summary: parts.join('，'), tone }
    }
    case 'runtime.event': {
      const { kind, summary } = event.payload
      return {
        ...base,
        category: 'runtime',
        label: '运行时',
        summary: `${RUNTIME_KIND_LABELS[kind] ?? kind}：${summary}`,
        tone: 'neutral'
      }
    }
    case 'tool.event': {
      const { name, status, summary } = event.payload
      return {
        ...base,
        category: 'tool',
        label: '工具',
        summary: `${name} ${TOOL_STATUS_LABELS[status] ?? status}：${summary}`,
        tone: status === 'denied' ? 'warning' : status === 'completed' ? 'success' : 'info'
      }
    }
    case 'validation.result': {
      const { ok, attempt, issueCount, summary } = event.payload
      return {
        ...base,
        category: 'validation',
        label: '校验',
        summary: ok
          ? `校验通过（第 ${attempt} 次）：${summary}`
          : `校验失败（第 ${attempt} 次，发现 ${issueCount} 个问题）：${summary}`,
        tone: ok ? 'success' : 'danger'
      }
    }
    case 'approval.requested': {
      const { approval } = event.payload
      return {
        ...base,
        category: 'approval',
        label: '审批',
        summary: `请求批准写入 ${approval.targetPath}`,
        tone: 'warning'
      }
    }
    case 'approval.resolved': {
      const { approvalId, approved } = event.payload
      return {
        ...base,
        category: 'approval',
        label: '审批',
        summary: approved ? `已批准写入（审批 ${approvalId}）` : `已拒绝写入（审批 ${approvalId}）`,
        tone: approved ? 'success' : 'warning'
      }
    }
    case 'commit.intent': {
      const { targetPath } = event.payload
      return {
        ...base,
        category: 'commit',
        label: '写入',
        summary: `准备写入 ${targetPath}`,
        tone: 'info'
      }
    }
    case 'commit.result': {
      const { ok, targetPath, errorCode } = event.payload
      return {
        ...base,
        category: 'commit',
        label: '写入',
        summary: ok ? `写入成功：${targetPath}` : `写入失败：${targetPath}（${errorCode ?? 'write_failed'}）`,
        tone: ok ? 'success' : 'danger'
      }
    }
    case 'artifact.ready': {
      const { artifact } = event.payload
      return {
        ...base,
        category: 'artifact',
        label: '产物',
        summary: `产物已生成：${artifact.name}`,
        tone: 'success'
      }
    }
    case 'task.failed': {
      const { code, message } = event.payload
      const copy = errorCopyFor(code)
      return {
        ...base,
        category: 'error',
        label: '错误',
        summary: `任务未完成：${copy.title}（${code}）：${message}`,
        tone: 'danger'
      }
    }
  }
}

/** Builds the readable timeline from a possibly duplicated / out-of-order event log. */
export function buildTaskTimeline(events: readonly TaskEvent[]): TaskTimelineEntry[] {
  const seen = new Set<string>()
  const unique: TaskEvent[] = []
  for (const event of events) {
    const key = `${event.taskId}:${event.seq}`
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(event)
  }
  unique.sort((a, b) => a.seq - b.seq)
  return unique.map(describeTaskEvent)
}

/** Short digest for dense UI (first 12 hex characters). */
export function shortHash(sha256: string, length = 12): string {
  const value = (sha256 ?? '').trim()
  if (value.length <= length) return value
  return value.slice(0, length)
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '未知大小'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Active states that should read as "in flight" and pulse in the status pill. */
export function taskStatePulses(state: TaskState): boolean {
  switch (state) {
    case 'queued':
    case 'preparing':
    case 'running':
    case 'validating':
    case 'committing':
    case 'cancelling':
      return true
    case 'awaitingApproval':
    case 'succeeded':
    case 'failed':
    case 'rejected':
    case 'cancelled':
    case 'interrupted':
    default:
      return false
  }
}

/** Elapsed time between the first and last timeline entry, or null when it cannot be computed. */
export function timelineDurationMs(entries: readonly TaskTimelineEntry[]): number | null {
  if (entries.length < 2) return null
  const start = Date.parse(entries[0].timestamp)
  const end = Date.parse(entries[entries.length - 1].timestamp)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null
  return end - start
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.round(ms)} 毫秒`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)} 秒`
  const minutes = Math.floor(seconds / 60)
  const rest = Math.round(seconds - minutes * 60)
  return `${minutes} 分 ${rest} 秒`
}

/** Compact local timestamp for dense history rows; falls back to the raw value when unparseable. */
export function formatTaskTime(value: string): string {
  const raw = (value ?? '').trim()
  if (!raw) return ''
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return raw
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * Controlled conversion from an artifact path to an anchor href.
 *
 * Only relative workspace paths and explicit http(s) URLs are allowed; every other scheme
 * (javascript:, data:, vbscript:, file:, drive letters…), absolute paths and parent traversal
 * are rejected and yield null so the UI can render a non-clickable fallback instead.
 */
export function resolveArtifactHref(path: string): string | null {
  const trimmed = (path ?? '').trim()
  if (!trimmed) return null
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed)
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
    } catch {
      return null
    }
  }
  // Any other URL scheme (javascript:, data:, vbscript:, blob:, file:, C: …) is rejected.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null
  if (/^[\\/]/.test(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed)) return null

  const normalized = trimmed.replace(/\\/g, '/').replace(/^\.\//, '')
  const segments = normalized.split('/').filter((segment) => segment.length > 0 && segment !== '.')
  if (segments.length === 0) return null
  if (segments.some((segment) => segment === '..')) return null
  return `./${segments.map((segment) => encodeURIComponent(segment)).join('/')}`
}

/* ------------------------------------------------------------------ *
 * Stage rail — a structured "what is happening / what comes next" view.
 *
 * Stages are derived from observed `state.changed` events plus the persisted
 * record; nothing is invented. When the log does not say where a task stopped
 * (cancelled / interrupted) the last observed stage stays highlighted and the
 * remaining stages stay pending.
 * ------------------------------------------------------------------ */

export type TaskStageId = 'queued' | 'preparing' | 'running' | 'validating' | 'approval' | 'committing' | 'done'

export interface TaskStage {
  readonly id: TaskStageId
  readonly label: string
  readonly hint: string
}

export const TASK_STAGES: readonly TaskStage[] = [
  { id: 'queued', label: '排队', hint: '等待执行器空闲' },
  { id: 'preparing', label: '准备', hint: '建立执行器会话与工作区' },
  { id: 'running', label: '执行', hint: '执行器生成候选内容' },
  { id: 'validating', label: '校验', hint: '独立校验候选内容' },
  { id: 'approval', label: '审批', hint: '等待你批准后才会写入' },
  { id: 'committing', label: '写入', hint: '把已批准的内容写入目标文件' },
  { id: 'done', label: '完成', hint: '产物已写入并通过校验' }
]

export type TaskStageStatus = 'pending' | 'active' | 'done' | 'failed' | 'skipped'

export interface TaskStageState {
  readonly stage: TaskStage
  readonly status: TaskStageStatus
}

export interface TaskStageView {
  readonly stages: readonly TaskStageState[]
  readonly currentId: TaskStageId | null
}

/** Stage a state belongs to; `null` for `cancelling` and every terminal failure. */
export function taskStageOfState(state: TaskState): TaskStageId | null {
  switch (state) {
    case 'queued':
      return 'queued'
    case 'preparing':
      return 'preparing'
    case 'running':
      return 'running'
    case 'validating':
      return 'validating'
    case 'awaitingApproval':
      return 'approval'
    case 'committing':
      return 'committing'
    case 'succeeded':
      return 'done'
    default:
      return null
  }
}

/** Where a failure code most plausibly stopped the task. */
export function taskStageOfFailure(code: TaskFailureCode): TaskStageId {
  switch (code) {
    case 'gateway_offline':
    case 'runtime_unavailable':
    case 'start_timeout':
    case 'isolation_unverified':
      return 'preparing'
    case 'validation_failed':
      return 'validating'
    case 'approval_rejected':
    case 'approval_stale':
    case 'approval_replayed':
    case 'target_changed':
    case 'candidate_changed':
    case 'input_changed':
      return 'approval'
    case 'write_failed':
    case 'disk_full':
      return 'committing'
    default:
      return 'running'
  }
}

export function deriveTaskStages(task: TaskRecord | null, events: readonly TaskEvent[]): TaskStageView {
  const stages: Array<{ stage: TaskStage; status: TaskStageStatus }> = TASK_STAGES.map((stage) => ({
    stage,
    status: 'pending' as TaskStageStatus
  }))
  if (!task) return { stages, currentId: null }

  let lastKnown: TaskStageId | null = null
  for (const event of events) {
    if (event.type !== 'state.changed') continue
    const id = taskStageOfState(event.payload.to)
    if (id) lastKnown = id
  }

  const terminal = isTerminalTaskState(task.state)
  let currentId: TaskStageId | null
  if (!terminal) {
    currentId = taskStageOfState(task.state) ?? lastKnown
  } else if (task.state === 'succeeded') {
    currentId = 'done'
  } else if (task.state === 'failed' || task.state === 'rejected') {
    currentId = task.error ? taskStageOfFailure(task.error.code) : (lastKnown ?? 'running')
  } else {
    currentId = lastKnown
  }

  if (task.state === 'succeeded') {
    for (const entry of stages) entry.status = 'done'
    return { stages, currentId }
  }

  const currentIndex = currentId ? TASK_STAGES.findIndex((stage) => stage.id === currentId) : -1
  const failed = task.state === 'failed' || task.state === 'rejected'
  const skipped = task.state === 'cancelled' || task.state === 'interrupted'
  stages.forEach((entry, index) => {
    if (index < currentIndex) entry.status = 'done'
    else if (index === currentIndex) entry.status = failed ? 'failed' : skipped ? 'skipped' : 'active'
    else entry.status = 'pending'
  })
  return { stages, currentId }
}

/* ------------------------------------------------------------------ *
 * Empty-state starters. Clicking one only prefills the composer and moves
 * focus into it — it never submits (see handoff/FRONTEND_CHATGPT_REDESIGN.md).
 * ------------------------------------------------------------------ */

export interface TaskSuggestion {
  readonly id: string
  readonly label: string
  readonly prompt: string
}

export const TASK_SUGGESTIONS: readonly TaskSuggestion[] = [
  { id: 'todos', label: '列出未完成事项', prompt: '列出所有未完成事项，按来源文件分组。' },
  { id: 'weekly', label: '整理成周报', prompt: '把目录里的会议纪要整理成一份周报，按主题分组并标注负责人。' },
  { id: 'verify', label: '核对数字与来源', prompt: '核对 report.md 中的数字与来源文件是否一致，列出不一致之处。' }
]

/* ------------------------------------------------------------------ *
 * History grouping (Recents-style buckets).
 * ------------------------------------------------------------------ */

export type HistoryBucket = 'today' | 'yesterday' | 'week' | 'older' | 'unknown'

export const HISTORY_BUCKET_LABELS: Record<Exclude<HistoryBucket, 'unknown'>, string> = {
  today: '今天',
  yesterday: '昨天',
  week: '本周',
  older: '更早'
}

export function historyBucket(updatedAt: string, now: number = Date.now()): HistoryBucket {
  const time = Date.parse(updatedAt ?? '')
  if (!Number.isFinite(time)) return 'unknown'
  const day = 24 * 60 * 60 * 1000
  const startOfToday = new Date(now)
  startOfToday.setHours(0, 0, 0, 0)
  const startOfYesterday = startOfToday.getTime() - day
  const startOfWeek = startOfToday.getTime() - 6 * day
  if (time >= startOfToday.getTime()) return 'today'
  if (time >= startOfYesterday) return 'yesterday'
  if (time >= startOfWeek) return 'week'
  return 'older'
}
