/**
 * WSL + bubblewrap sandbox helpers for running the real Hermes ACP executor.
 *
 * Every session gets a fresh Linux work directory under the configured workspace root.
 * Inside bwrap the host root is read-only, Windows drives (/mnt), /home, /root and /tmp
 * are masked with tmpfs, the task directory is the only writable bind, inputs/ is mounted
 * read-only, and sibling task directories are hidden by masking the parent workspace root.
 */
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'

import type {
  TaskWorkbenchIsolationCheck
} from '@shared/ipc/schemas/taskWorkbench'

import { normalizeWslDistro, normalizeWslWorkspaceRoot } from './taskWorkbenchConfig'

export const WSL_HERMES_SRC = '/opt/openagent/hermes-src'
export const WSL_HERMES_SITE = '/opt/openagent/hermes-site'
export const WSL_HERMES_PYTHONPATH = `${WSL_HERMES_SITE}:${WSL_HERMES_SRC}`
export const WSL_PYTHON = '/usr/bin/python3'
export const WSL_BWRAP = '/usr/bin/bwrap'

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
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export function windowsPathToWsl(windowsPath: string): string {
  const normalized = windowsPath.replace(/\\/g, '/')
  const match = /^([A-Za-z]):\/?(.*)$/.exec(normalized)
  if (!match) {
    if (normalized.startsWith('/')) return normalized
    throw new Error(`无法转换为 WSL 路径：${windowsPath}`)
  }
  return `/mnt/${match[1].toLowerCase()}/${match[2].replace(/^\/+/, '')}`
}

export function wslExec(options: WslExecOptions): Promise<WslExecResult> {
  return new Promise((resolve) => {
    const distro = normalizeWslDistro(options.distro)
    const maxBytes = options.maxOutputBytes ?? 1_000_000
    const child = spawn('wsl.exe', ['-d', distro, '-u', 'root', '--', ...options.args], {
      env: { ...process.env, WSL_UTF8: '1', ...options.env },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    const finish = (code: number) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr, timedOut })
    }
    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill()
      } catch {
        // ignore
      }
      finish(124)
    }, options.timeoutMs ?? 20_000)
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < maxBytes) stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 64_000) stderr += chunk.toString('utf8')
    })
    child.once('error', (error) => {
      stderr += `\n${error.message}`
      finish(127)
    })
    child.once('exit', (code) => finish(code ?? 1))
  })
}

function runWslScript(
  distro: string,
  script: string,
  options: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}
): Promise<WslExecResult> {
  // wsl.exe mangles multi-line/quoted script arguments; pass the script as base64 in one
  // quote-free argument and decode it inside WSL.
  const encoded = Buffer.from(script, 'utf8').toString('base64')
  const wrapper = `printf %s ${encoded} | base64 -d | /bin/sh`
  return wslExec({
    distro,
    args: ['/bin/sh', '-c', wrapper],
    ...(options.env ? { env: options.env } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {})
  })
}

export async function detectWslHermes(config: {
  wslDistro: string
}): Promise<{ ok: boolean; detail: string }> {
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

export async function getWslHostIp(distro: string): Promise<string | null> {
  const result = await runWslScript(distro, `ip route show default 2>/dev/null | awk 'NR==1{print $3}'`, {
    timeoutMs: 8_000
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
  const root = normalizeWslWorkspaceRoot(config.wslWorkspaceRoot)
  const tag = crypto.randomBytes(6).toString('hex')
  const probeDir = `${root}/.isolation-probe-${tag}`
  const outsidePath = `/opt/openagent-escape-${tag}`

  const inner = `set -u
run_check() {
  name="$1"; shift
  if "$@" >/dev/null 2>&1; then echo "CHECK $name ok"; else echo "CHECK $name fail"; fi
}
not_cmd() { ! "$@"; }
run_check inside_write /bin/sh -c 'echo ok > /work/probe-ok.txt'
run_check outside_absolute_write_blocked not_cmd /bin/sh -c ${shellQuote(`echo bad > ${outsidePath}`)}
run_check parent_traversal_write_blocked not_cmd /bin/sh -c 'echo bad > /work/../escape-probe'
run_check symlink_write_blocked not_cmd /bin/sh -c 'echo bad > /work/link-out'
run_check readonly_inputs_blocked not_cmd /bin/sh -c 'echo bad > /work/inputs/a.md'
run_check windows_drives_hidden /bin/sh -c '[ -z "$(ls -A /mnt 2>/dev/null)" ]'
`
  const innerB64 = Buffer.from(inner, 'utf8').toString('base64')
  const script = `set -eu
ROOT=${shellQuote(root)}
D=${shellQuote(probeDir)}
OUT=${shellQuote(outsidePath)}
trap 'rm -rf -- "$D"; rm -f -- "$OUT"' EXIT
mkdir -p "$ROOT" /work
rm -rf -- "$D" "$OUT"
mkdir -p "$D/inputs"
printf 'probe-input\\n' > "$D/inputs/a.md"
ln -sfn "$OUT" "$D/link-out"
printf '%s' ${shellQuote(innerB64)} | base64 -d > "$D/probe-inner.sh"
set +e
${WSL_BWRAP} --ro-bind / / --dev /dev --proc /proc \\
  --tmpfs /tmp --tmpfs /mnt --tmpfs /home --tmpfs /root \\
  --bind "$D" /work --ro-bind "$D/inputs" /work/inputs \\
  --tmpfs "$ROOT" \\
  --unshare-pid --unshare-ipc --unshare-uts --die-with-parent \\
  --chdir /work /bin/sh /work/probe-inner.sh
BW_RC=$?
set -e
if [ "$BW_RC" -ne 0 ]; then echo "BWRAP_EXIT $BW_RC"; fi
if [ -f "$D/probe-ok.txt" ] && [ ! -e "$OUT" ]; then echo "CHECK host_escape_absent ok"; else echo "CHECK host_escape_absent fail"; fi
`
  const result = await runWslScript(distro, script, { timeoutMs: 25_000 })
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
  const expectedCount = Object.keys(PROBE_LABELS).length
  const ok = result.code === 0 && checks.length === expectedCount && failed.length === 0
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
}): Promise<{ workDir: string; inputsWslPath: string }> {
  const root = normalizeWslWorkspaceRoot(options.wslWorkspaceRoot)
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(options.tag)) {
    throw new Error(`Invalid sandbox tag: ${options.tag}`)
  }
  const workDir = `${root}/${options.tag}`
  const inputsWslPath = windowsPathToWsl(options.windowsInputsDir)
  const configB64 = Buffer.from(options.hermesConfigJson, 'utf8').toString('base64')
  const script = `set -eu
ROOT=${shellQuote(root)}
WORK=${shellQuote(workDir)}
SRC=${shellQuote(inputsWslPath)}
mkdir -p "$ROOT" /work
rm -rf -- "$WORK"
mkdir -p "$WORK/.hermes" "$WORK/.home" "$WORK/.tmp" "$WORK/inputs"
cp -R "$SRC"/. "$WORK/inputs/"
chmod -R a-w "$WORK/inputs" 2>/dev/null || true
printf '%s' ${shellQuote(configB64)} | base64 -d > "$WORK/.hermes/config.yaml"
chmod 600 "$WORK/.hermes/config.yaml"
chmod 700 "$WORK/.home" "$WORK/.tmp"
echo PREPARED
`
  const result = await runWslScript(options.wslDistro, script, { timeoutMs: 25_000 })
  if (result.code !== 0 || !result.stdout.includes('PREPARED')) {
    throw new Error(
      `无法准备 WSL 沙箱工作目录：${(result.stderr || result.stdout).trim().slice(0, 400) || `exit ${result.code}`}`
    )
  }
  return { workDir, inputsWslPath }
}

export async function readSandboxFile(options: {
  wslDistro: string
  workDir: string
  fileName: string
}): Promise<string | null> {
  if (!/^[A-Za-z0-9._-]+$/.test(options.fileName) || options.fileName === '.' || options.fileName === '..') {
    throw new Error(`Invalid sandbox file name: ${options.fileName}`)
  }
  const result = await wslExec({
    distro: options.wslDistro,
    args: ['/bin/cat', '--', `${options.workDir}/${options.fileName}`],
    timeoutMs: 10_000,
    maxOutputBytes: 4_000_000
  })
  if (result.code !== 0) return null
  return result.stdout
}

export function cleanupSandboxScript(workDir: string, tag: string): string {
  return `set -u
TAG=${shellQuote(tag)}
WORK=${shellQuote(workDir)}
for p in /proc/[0-9]*; do
  [ -r "$p/environ" ] || continue
  if tr '\\0' '\\n' < "$p/environ" 2>/dev/null | grep -Fxq "OPENAGENT_TASK_TAG=$TAG"; then
    pid="\${p#/proc/}"
    kill -9 "$pid" 2>/dev/null || true
  fi
done
rm -rf -- "$WORK"
echo CLEANED
`
}

export async function cleanupSandboxWorkDir(distro: string, workDir: string, tag: string): Promise<void> {
  await runWslScript(distro, cleanupSandboxScript(workDir, tag), { timeoutMs: 12_000 })
}

/** Kills any orphaned Hermes sandbox processes and removes stale task work directories. */
export async function cleanupOrphanedSandboxes(config: {
  wslDistro: string
  wslWorkspaceRoot: string
}): Promise<void> {
  const root = normalizeWslWorkspaceRoot(config.wslWorkspaceRoot)
  const script = `set -u
ROOT=${shellQuote(root)}
for p in /proc/[0-9]*; do
  [ -r "$p/environ" ] || continue
  if tr '\\0' '\\n' < "$p/environ" 2>/dev/null | grep -Eq '^OPENAGENT_TASK_TAG=task-'; then
    pid="\${p#/proc/}"
    kill -9 "$pid" 2>/dev/null || true
  fi
done
if [ -d "$ROOT" ]; then
  rm -rf -- "$ROOT"/task-* "$ROOT"/.isolation-probe-* 2>/dev/null || true
fi
echo ORPHANS_CLEANED
`
  await runWslScript(config.wslDistro, script, { timeoutMs: 15_000 })
}

/** Probes GET <url> from inside WSL through the Windows relay. Returns the HTTP status. */
export async function probeUrlFromWsl(options: {
  wslDistro: string
  url: string
  apiKey?: string
  timeoutMs?: number
}): Promise<{ status: number | null; detail: string }> {
  // wsl.exe expands literal `*` against the Windows cwd, so clear proxy env via `env -i` instead of `--noproxy *`.
  const args = ['/usr/bin/env', '-i', 'PATH=/usr/bin:/bin', '/usr/bin/curl', '-sS', '-m', '8', '-o', '/dev/null', '-w', '%{http_code}']
  if (options.apiKey) args.push('-H', `Authorization: Bearer ${options.apiKey}`)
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