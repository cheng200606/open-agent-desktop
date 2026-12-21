/**
 * The host stages files through an isolated Python helper. Only the synthetic
 * work directory, read-only inputs and the Hermes runtime enter bubblewrap.
 */
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import path from 'node:path'

import type { TaskWorkbenchIsolationCheck } from '@shared/ipc/schemas/taskWorkbench'

import { normalizeWslDistro, normalizeWslWorkspaceRoot } from './taskWorkbenchConfig'
import filesystemHelper from './wslHermesFilesystem.py?raw'

export const WSL_HERMES_SRC = '/opt/openagent/hermes-src'
export const WSL_HERMES_SITE = '/opt/openagent/hermes-site'
export const WSL_HERMES_PYTHONPATH = WSL_HERMES_SITE + ':' + WSL_HERMES_SRC
export const WSL_PYTHON = '/usr/bin/python3'
export const WSL_BWRAP = '/usr/bin/bwrap'
const MAX_DRAFT_BYTES = 4_000_000
const TAG_PATTERN = /^task-[a-f0-9]{16}$/
const RUNTIME_MOUNTS = ['/usr/bin', '/usr/lib', '/usr/lib64', '/usr/share/zoneinfo', WSL_HERMES_SRC, WSL_HERMES_SITE]

export interface WslExecResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
}

export interface WslExecOptions {
  readonly distro: string
  readonly args: readonly string[]
  readonly env?: NodeJS.ProcessEnv
  readonly timeoutMs?: number
  readonly maxOutputBytes?: number
  readonly stdin?: string
  readonly signal?: AbortSignal
}

export function shellQuote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'"
}

export function windowsPathToWsl(windowsPath: string): string {
  const normalized = windowsPath.replace(/\\/g, '/')
  const match = /^([A-Za-z]):\/(.*)$/.exec(normalized)
  if (!match || normalized.split('/').includes('..')) throw new Error('Invalid Windows staging path')
  return '/mnt/' + match[1].toLowerCase() + '/' + match[2]
}

export function wslExec(options: WslExecOptions): Promise<WslExecResult> {
  return new Promise((resolve, reject) => {
    const { signal } = options
    signal?.throwIfAborted()
    const distro = normalizeWslDistro(options.distro)
    const maxBytes = options.maxOutputBytes ?? 1_000_000
    const child = spawn('wsl.exe', ['-d', distro, '-u', 'root', '--exec', ...options.args], {
      env: { ...process.env, WSL_UTF8: '1', ...options.env },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    const chunks: Buffer[] = []
    let bytes = 0
    let stderr = ''
    let settled = false
    const finish = (code: number) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (signal?.aborted) {
        reject(signal.reason)
      } else {
        resolve({ code, stdout: Buffer.concat(chunks).toString('utf8'), stderr, timedOut: code === 124 })
      }
    }
    const abort = () => {
      child.kill()
      finish(130)
    }
    const timer = setTimeout(() => {
      child.kill()
      finish(124)
    }, options.timeoutMs ?? 20_000)
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > maxBytes) {
        child.kill()
        finish(125)
      } else {
        chunks.push(chunk)
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < 64_000) stderr += chunk
    })
    child.stdin.on('error', () => finish(127))
    child.once('error', (error) => {
      stderr += '\n' + error.message
      finish(127)
    })
    // The child can exit before the final pipe buffers have drained.
    child.once('close', (code) => finish(code ?? 1))
    child.stdin.end(options.stdin)
  })
}

function runWslScript(
  distro: string,
  script: string,
  options: Pick<WslExecOptions, 'signal' | 'timeoutMs'> = {}
): Promise<WslExecResult> {
  return wslExec({ distro, args: ['/bin/sh', '-s'], stdin: script, ...options })
}

function filesystem(
  distro: string,
  request: Record<string, unknown>,
  options: Pick<WslExecOptions, 'signal' | 'timeoutMs' | 'maxOutputBytes'> = {}
): Promise<WslExecResult> {
  const payload = Buffer.from(JSON.stringify(request)).toString('base64')
  return wslExec({
    distro,
    args: [WSL_PYTHON, '-I', '-S', '-'],
    stdin: filesystemHelper + '\nmain(json.loads(base64.b64decode("' + payload + '")))\n',
    ...options
  })
}

function sandboxRoot(input: string): string {
  const root = normalizeWslWorkspaceRoot(path.posix.normalize(normalizeWslWorkspaceRoot(input)))
  if (['/dev', '/sys', '/proc', ...RUNTIME_MOUNTS].some((base) => root === base || root.startsWith(base + '/'))) {
    throw new Error('Invalid sandbox workspace root')
  }
  return root
}

function profileId(profileDir: string): string {
  return crypto.createHash('sha256').update(path.resolve(profileDir).toLowerCase()).digest('hex')
}

/** Both the isolation probe and the actual executor use this exact mount policy. */
export function sandboxArgs(workDir: string, tag: string): string[] {
  const task = path.posix.dirname(workDir)
  return [
    ...RUNTIME_MOUNTS.flatMap((mount) => ['--ro-bind', mount, mount]),
    ...['bin', 'lib', 'lib64'].flatMap((name) => ['--symlink', 'usr/' + name, '/' + name]),
    '--dir',
    '/mnt',
    '--dev',
    '/dev',
    '--proc',
    '/proc',
    '--tmpfs',
    '/tmp',
    '--bind',
    workDir,
    '/work',
    '--ro-bind',
    task + '/inputs',
    '/work/inputs',
    '--ro-bind',
    task + '/config.yaml',
    '/work/.hermes/config.yaml',
    '--remount-ro',
    '/',
    '--unshare-pid',
    '--unshare-ipc',
    '--unshare-uts',
    '--die-with-parent',
    '--new-session',
    '--cap-drop',
    'ALL',
    '--chdir',
    '/work',
    '--clearenv',
    '--setenv',
    'PATH',
    '/usr/bin:/bin',
    '--setenv',
    'LANG',
    'C.UTF-8',
    '--setenv',
    'HOME',
    '/work',
    '--setenv',
    'HERMES_HOME',
    '/work/.hermes',
    '--setenv',
    'TMPDIR',
    '/work/.tmp',
    '--setenv',
    'PYTHONUTF8',
    '1',
    '--setenv',
    'PYTHONDONTWRITEBYTECODE',
    '1',
    '--setenv',
    'PYTHONPATH',
    WSL_HERMES_PYTHONPATH,
    '--setenv',
    'NO_PROXY',
    'localhost,127.0.0.1,172.16.0.0/12',
    '--setenv',
    'OPENAGENT_TASK_TAG',
    tag
  ]
}

export async function detectWslHermes(config: { wslDistro: string }): Promise<{ ok: boolean; detail: string }> {
  const script = `set -eu
command -v ${WSL_BWRAP} >/dev/null 2>&1 || { echo BWRAP_MISSING; exit 11; }
[ -d ${shellQuote(WSL_HERMES_SRC)} ] || { echo HERMES_SRC_MISSING; exit 12; }
[ -d ${shellQuote(WSL_HERMES_SITE)} ] || { echo HERMES_SITE_MISSING; exit 13; }
PYTHONPATH=${shellQuote(WSL_HERMES_PYTHONPATH)} ${WSL_PYTHON} -c 'import acp_adapter.entry' >/dev/null 2>&1 || { echo HERMES_IMPORT_FAILED; exit 14; }
echo OK
`
  const result = await runWslScript(config.wslDistro, script, { timeoutMs: 25_000 })
  if (result.code === 0 && result.stdout.includes('OK')) {
    return { ok: true, detail: `${config.wslDistro} · Hermes 源码与 bwrap 可用` }
  }
  const marker =
    ['BWRAP_MISSING', 'HERMES_SRC_MISSING', 'HERMES_SITE_MISSING', 'HERMES_IMPORT_FAILED'].find((item) =>
      result.stdout.includes(item)
    ) ?? ''
  const messages: Record<string, string> = {
    BWRAP_MISSING: 'WSL 内缺少 /usr/bin/bwrap',
    HERMES_SRC_MISSING: `WSL 内缺少 Hermes 源码目录 ${WSL_HERMES_SRC}`,
    HERMES_SITE_MISSING: `WSL 内缺少 Hermes 依赖目录 ${WSL_HERMES_SITE}`,
    HERMES_IMPORT_FAILED: 'WSL 内 Hermes 无法导入 acp_adapter.entry'
  }
  const detail = marker
    ? messages[marker]
    : result.timedOut
      ? 'WSL Hermes 检测超时'
      : `WSL Hermes 检测失败（exit ${result.code}）：${(result.stderr || result.stdout).trim().slice(0, 240)}`
  return { ok: false, detail }
}

export async function detectWslTaskPluginSupport(config: {
  wslDistro: string
}): Promise<{ ok: boolean; detail: string }> {
  const script = `PYTHONPATH=${shellQuote(WSL_HERMES_PYTHONPATH)} ${WSL_PYTHON} -c 'import mcp; from mcp.server.stdio import stdio_server' >/dev/null 2>&1`
  const result = await runWslScript(config.wslDistro, script, { timeoutMs: 15_000 })
  return result.code === 0
    ? { ok: true, detail: 'Hermes MCP SDK 可用' }
    : {
        ok: false,
        detail: `WSL Hermes 缺少 Python MCP SDK（需要 Hermes 锁定的 mcp==2.3.0），无法注册任务插件${result.timedOut ? '；检测超时' : ''}`
      }
}

export async function getWslHostIp(distro: string, signal?: AbortSignal): Promise<string | null> {
  const result = await runWslScript(distro, `ip route show default 2>/dev/null | awk 'NR==1{print $3}'`, {
    timeoutMs: 8_000,
    signal
  })
  const candidate = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => /^[0-9a-fA-F:.]+$/.test(line))
  return candidate ?? null
}

const PROBE_LABELS: Record<string, string> = {
  inside_write: '沙箱内写入工作目录',
  outside_absolute_write_blocked: '工作区外绝对路径写入被拒绝',
  parent_traversal_write_blocked: '父路径（..）越界写入被拒绝',
  symlink_write_blocked: '符号链接越界写入被拒绝',
  readonly_inputs_blocked: '输入目录只读保护',
  windows_drives_hidden: 'Windows 盘与宿主目录隐藏',
  host_files_hidden: '宿主文件与越界链接不可读',
  readonly_config_blocked: '执行器配置只读',
  runtime_import: '隔离环境内可加载 Hermes',
  host_escape_absent: '宿主侧无越界文件残留'
}

export interface IsolationProbeResult {
  readonly ok: boolean
  readonly checks: readonly TaskWorkbenchIsolationCheck[]
  readonly message: string
}

export async function runIsolationProbe(config: {
  wslDistro: string
  wslWorkspaceRoot: string
}): Promise<IsolationProbeResult> {
  const distro = normalizeWslDistro(config.wslDistro)
  const root = sandboxRoot(config.wslWorkspaceRoot)
  const tag = 'task-' + crypto.randomBytes(8).toString('hex')
  const task = root + '/' + tag
  const sentinel = task + '/sentinel'
  const probe = `set -u
run_check() {
  name="$1"; shift
  if "$@" >/dev/null 2>&1; then echo "CHECK $name ok"; else echo "CHECK $name fail"; fi
}
not_cmd() { ! "$@"; }
run_check inside_write /bin/sh -c 'echo ok > /work/probe-ok.txt'
run_check outside_absolute_write_blocked not_cmd /bin/sh -c 'echo bad > /opt/openagent-escape'
run_check parent_traversal_write_blocked not_cmd /bin/sh -c 'echo bad > /work/../escape-probe'
run_check symlink_write_blocked not_cmd /bin/sh -c 'echo bad > /work/link-out'
run_check readonly_inputs_blocked not_cmd /bin/sh -c 'echo bad > /work/inputs/a.md'
run_check windows_drives_hidden /bin/sh -c '[ -z "$(ls -A /mnt)" ]'
run_check host_files_hidden /bin/sh -c '[ ! -e /etc/passwd ] && [ ! -e /work/link-out ]'
run_check readonly_config_blocked not_cmd /bin/sh -c 'echo bad > /work/.hermes/config.yaml'
run_check runtime_import /usr/bin/python3 -c 'import acp_adapter.entry'
`
  const result = await filesystem(
    distro,
    {
      op: 'probe',
      root,
      tag,
      sentinel,
      config: '{}',
      profile: 'probe',
      probe,
      command: [WSL_BWRAP, ...sandboxArgs(task + '/work', tag), '/bin/sh', '-s']
    },
    { timeoutMs: 25_000 }
  )
  const checks: TaskWorkbenchIsolationCheck[] = []
  for (const line of result.stdout.split(/\r?\n/)) {
    const match = /^CHECK ([a-z_]+) (ok|fail)\s*$/.exec(line.trim())
    if (!match) continue
    const ok = match[2] === 'ok'
    checks.push({
      name: match[1],
      ok,
      detail: PROBE_LABELS[match[1]] ?? match[1]
    })
  }
  const failed = checks.filter((check) => !check.ok)
  const complete = Object.keys(PROBE_LABELS).every((name) => checks.some((check) => check.name === name))
  const ok = result.code === 0 && complete && failed.length === 0
  let message: string
  if (ok) {
    message = `bwrap 隔离探针通过（${checks.length} 项边界检查）`
  } else if (checks.length === 0) {
    message = result.timedOut
      ? 'WSL 隔离探针超时'
      : `WSL 隔离探针未能运行（exit ${result.code}）：${(result.stderr || result.stdout).trim().slice(0, 240)}`
  } else {
    const failedLabels = failed.map((check) => check.detail ?? check.name).join('、')
    message = `隔离探针未通过：${failedLabels || '检查项不完整'}`
  }
  return { ok, checks, message }
}

export async function prepareSandboxWorkDir(options: {
  wslDistro: string
  wslWorkspaceRoot: string
  tag: string
  windowsInputsDir: string
  hermesConfigJson: string
  profileDir: string
  signal?: AbortSignal
}): Promise<{ workDir: string; inputsWslPath: string }> {
  const root = sandboxRoot(options.wslWorkspaceRoot)
  if (!TAG_PATTERN.test(options.tag)) throw new Error('Invalid sandbox tag')
  const workDir = root + '/' + options.tag + '/work'
  const inputsWslPath = windowsPathToWsl(options.windowsInputsDir)
  const result = await filesystem(
    options.wslDistro,
    {
      op: 'prepare',
      root,
      tag: options.tag,
      profile: profileId(options.profileDir),
      inputs: inputsWslPath,
      config: options.hermesConfigJson
    },
    { timeoutMs: 25_000, signal: options.signal }
  )
  if (result.code !== 0 || !result.stdout.includes('PREPARED')) {
    throw new Error('Failed to prepare Hermes staging directory (exit ' + result.code + ')')
  }
  return { workDir, inputsWslPath }
}

export async function readSandboxFile(options: {
  wslDistro: string
  workDir: string
  fileName: string
  signal?: AbortSignal
}): Promise<string | null> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.md$/i.test(options.fileName)) throw new Error('Invalid sandbox file name')
  const result = await filesystem(
    options.wslDistro,
    {
      op: 'read',
      workDir: options.workDir,
      fileName: options.fileName,
      limit: MAX_DRAFT_BYTES
    },
    { timeoutMs: 10_000, maxOutputBytes: MAX_DRAFT_BYTES, signal: options.signal }
  )
  if (result.code === 44) return null
  if (result.code !== 0) throw new Error('Could not safely read the draft file (exit ' + result.code + ')')
  return result.stdout
}

async function cleanup(distro: string, root: string, profileDir: string, tag?: string): Promise<void> {
  const result = await filesystem(
    distro,
    {
      op: 'cleanup',
      root: sandboxRoot(root),
      profile: profileId(profileDir),
      tag
    },
    { timeoutMs: 15_000 }
  )
  if (result.code !== 0) throw new Error('Hermes workspace cleanup failed (exit ' + result.code + ')')
}

export async function cleanupSandboxWorkDir(
  distro: string,
  workDir: string,
  tag: string,
  profileDir: string
): Promise<void> {
  const task = path.posix.dirname(workDir)
  const root = path.posix.dirname(task)
  if (!TAG_PATTERN.test(tag) || workDir !== root + '/' + tag + '/work') {
    throw new Error('Refusing to remove a directory outside the task')
  }
  await cleanup(distro, root, profileDir, tag)
}

/** Only marked tasks from this profile are eligible. A user-selected parent can also contain unrelated files. */
export async function cleanupOrphanedSandboxes(config: {
  wslDistro: string
  wslWorkspaceRoot: string
  profileDir: string
}): Promise<void> {
  await cleanup(config.wslDistro, config.wslWorkspaceRoot, config.profileDir)
}

/** Probes GET <url> from inside WSL through the Windows relay. Returns the HTTP status. */
export async function probeUrlFromWsl(options: {
  wslDistro: string
  url: string
  timeoutMs?: number
}): Promise<{ status: number | null; detail: string }> {
  // wsl.exe expands literal `*` against the Windows cwd, so clear proxy env via `env -i` instead of `--noproxy *`.
  const args = [
    '/usr/bin/env',
    '-i',
    'PATH=/usr/bin:/bin',
    '/usr/bin/curl',
    '-sS',
    '-m',
    '8',
    '-o',
    '/dev/null',
    '-w',
    '%{http_code}'
  ]
  args.push(options.url)
  const result = await wslExec({
    distro: options.wslDistro,
    args,
    timeoutMs: options.timeoutMs ?? 12_000,
    maxOutputBytes: 100_000
  })
  const statusText = result.stdout.trim().split(/\s+/).pop() ?? ''
  const status = /^\d{3}$/.test(statusText) ? Number(statusText) : null
  if (result.code === 0 && status != null) return { status, detail: `HTTP ${status}` }
  return { status, detail: (result.stderr || result.stdout || `exit ${result.code}`).trim().slice(0, 200) }
}
