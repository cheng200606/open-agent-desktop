/**
 * Per-session bridge for explicitly exposed read-only developer plugins.
 *
 * A small Python listener lives on the WSL-facing Windows interface. Hermes
 * receives only a stdio MCP shim; calls cross the boundary through a random
 * per-session URL and are resolved again against the live plugin allowlist.
 */
import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process'
import crypto from 'node:crypto'
import { isIPv4 } from 'node:net'

import type { OpenAgentPluginToolResult, OpenAgentTaskToolDescriptor } from '@shared/ai/openAgentPlugins'

import { WSL_PYTHON } from './wslHermesSandbox'

const MAX_TASK_TOOLS = 32
const MAX_INPUT_BYTES = 64 * 1024
const MAX_OUTPUT_BYTES = 128 * 1024
export const TASK_PLUGIN_SERVER_NAME = 'openagent_plugins'

const HOST_SCRIPT = String.raw`
import json, sys, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

class BridgeServer(ThreadingHTTPServer):
    request_queue_size = 32

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 20

    def log_message(self, fmt, *args):
        return

    def reply(self, payload, status=200):
        data = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)
        self.close_connection = True

    def do_GET(self):
        self.reply({"error": "method_not_allowed"}, 405)

    def do_POST(self):
        if self.path not in (self.prefix + "/list", self.prefix + "/call"):
            return self.reply({"error": "not_found"}, 404)
        if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) != 1:
            return self.reply({"error": "invalid_request"}, 400)
        try:
            size = int(self.headers.get("Content-Length", "-1"))
        except ValueError:
            return self.reply({"error": "invalid_request"}, 400)
        if size < 0 or size > 65536:
            return self.reply({"error": "payload_too_large"}, 413)
        try:
            request = json.loads(self.rfile.read(size).decode("utf-8")) if size else {}
            if not isinstance(request, dict):
                raise ValueError("object required")
        except Exception:
            return self.reply({"error": "invalid_json"}, 400)
        marker = "LIST" if self.path.endswith("/list") else "CALL"
        with self.condition:
            if self.closed or len(self.pending) >= 8:
                return self.reply({"error": "bridge_busy"}, 503)
            call_id = Handler.next_call_id
            Handler.next_call_id += 1
            self.pending[call_id] = None
            print("%s %d %s" % (marker, call_id, json.dumps(request, ensure_ascii=True, separators=(",", ":"))), flush=True)
            self.condition.wait_for(lambda: self.pending.get(call_id) is not None or self.closed, timeout=15)
            response = self.pending.pop(call_id, None)
        if response is None:
            return self.reply({"ok": False, "error": "插件桥接已关闭或调用超时"}, 503)
        self.reply(response)

def main():
    settings = json.loads(sys.stdin.buffer.readline())
    Handler.prefix = "/p/" + settings["token"]
    Handler.pending = {}
    Handler.condition = threading.Condition()
    Handler.next_call_id = 1
    Handler.closed = False
    with BridgeServer((settings["host"], 0), Handler) as server:
        def read_results():
            try:
                for raw in sys.stdin.buffer:
                    if raw == b"QUIT\n":
                        break
                    try:
                        marker, call_id, payload = raw.decode("utf-8").rstrip("\n").split(" ", 2)
                        if marker != "RESULT":
                            continue
                        with Handler.condition:
                            if int(call_id) in Handler.pending:
                                Handler.pending[int(call_id)] = json.loads(payload)
                                Handler.condition.notify_all()
                    except Exception:
                        continue
            finally:
                Handler.closed = True
                with Handler.condition:
                    Handler.condition.notify_all()
                server.shutdown()

        threading.Thread(target=read_results, daemon=True).start()
        print("PLUGIN_BRIDGE_READY %d" % server.server_address[1], flush=True)
        server.serve_forever(poll_interval=0.2)

if __name__ == "__main__":
    main()
`

/** Minimal MCP stdio server mounted in the same bwrap session as Hermes. */
export const TASK_PLUGIN_GUEST_SCRIPT = String.raw`
import json, os, sys, urllib.request

BASE = os.environ["OPENAGENT_PLUGIN_BRIDGE_URL"]

def send(payload):
    sys.stdout.buffer.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n")
    sys.stdout.buffer.flush()

def request(path, payload):
    data = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    req = urllib.request.Request(BASE + path, data=data, headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=20) as response:
        return json.loads(response.read(262145).decode("utf-8"))

for raw in sys.stdin.buffer:
    message = None
    try:
        message = json.loads(raw)
        method = message.get("method")
        request_id = message.get("id")
        if method == "initialize":
            result = {
                "protocolVersion": (message.get("params") or {}).get("protocolVersion", "2024-11-05"),
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": "openagent-task-plugins", "version": "1.0.0"}
            }
        elif method == "tools/list":
            result = request("/list", {})
        elif method == "tools/call":
            params = message.get("params") or {}
            response = request("/call", {"name": params.get("name"), "arguments": params.get("arguments") or {}})
            if response.get("ok"):
                value = response.get("result")
                text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, separators=(",", ":"))
                result = {"content": [{"type": "text", "text": text}]}
                if isinstance(value, dict):
                    result["structuredContent"] = value
            else:
                result = {"content": [{"type": "text", "text": str(response.get("error") or "插件调用失败")}], "isError": True}
        elif method == "ping":
            result = {}
        elif method and method.startswith("notifications/"):
            continue
        else:
            if request_id is None:
                continue
            send({"jsonrpc": "2.0", "id": request_id, "error": {"code": -32601, "message": "method_not_found"}})
            continue
        if request_id is not None:
            send({"jsonrpc": "2.0", "id": request_id, "result": result})
    except Exception as error:
        if message and message.get("id") is not None:
            send({"jsonrpc": "2.0", "id": message["id"], "error": {"code": -32603, "message": "plugin_bridge_unavailable"}})
`

export interface TaskPluginRuntime {
  listTaskTools(): Promise<readonly OpenAgentTaskToolDescriptor[]>
  invokeTaskTool(publicName: string, input: unknown): Promise<OpenAgentPluginToolResult>
}

export interface TaskPluginMcpServer {
  readonly name: typeof TASK_PLUGIN_SERVER_NAME
  readonly command: typeof WSL_PYTHON
  readonly args: readonly string[]
  readonly env: readonly { readonly name: string; readonly value: string }[]
}

export interface TaskPluginBridgeHandle {
  readonly mcpServer: TaskPluginMcpServer
  readonly toolCount: number
  close(): Promise<void>
}

export interface StartTaskPluginBridgeOptions {
  readonly runtime: TaskPluginRuntime
  readonly pythonPath: string
  readonly listenHost: string
  readonly env?: NodeJS.ProcessEnv
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (child.exitCode != null || child.signalCode != null) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolve()
    }, timeoutMs)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    try {
      child.stdin?.end()
    } catch {
      child.kill()
    }
  })
}

function publicTool(descriptor: OpenAgentTaskToolDescriptor): Record<string, unknown> {
  return {
    name: descriptor.name,
    description: `[Read-only local plugin: ${descriptor.pluginId}] ${descriptor.description}`.slice(0, 500),
    inputSchema: descriptor.inputSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
  }
}

/** Starts a bridge only when at least one tool has both explicit opt-in flags. */
export async function startTaskPluginBridge(
  options: StartTaskPluginBridgeOptions
): Promise<TaskPluginBridgeHandle | null> {
  const { runtime, pythonPath, listenHost, signal } = options
  signal?.throwIfAborted()
  if (!isIPv4(listenHost) || listenHost === '0.0.0.0') throw new Error('Invalid plugin bridge host')
  const tools = await runtime.listTaskTools()
  signal?.throwIfAborted()
  if (tools.length === 0) return null
  if (tools.length > MAX_TASK_TOOLS) throw new Error('Too many task-callable plugins')
  const descriptors = tools.map(publicTool)
  if (Buffer.byteLength(JSON.stringify(descriptors), 'utf8') > MAX_OUTPUT_BYTES) {
    throw new Error('Task plugin descriptors exceed the size limit')
  }

  const token = crypto.randomBytes(24).toString('hex')
  const env = options.env ?? process.env
  const child: ChildProcessWithoutNullStreams = spawn(pythonPath, ['-I', '-S', '-u', '-c', HOST_SCRIPT], {
    env: { SystemRoot: env.SystemRoot, WINDIR: env.WINDIR, PATH: env.PATH },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe']
  })
  child.stderr.resume()
  child.stdin.on('error', () => undefined)

  let closed: Promise<void> | null = null
  const writeResult = (id: number, result: OpenAgentPluginToolResult | { tools: typeof descriptors }): void => {
    if (closed) return
    let encoded = JSON.stringify(result)
    if (Buffer.byteLength(encoded, 'utf8') > MAX_OUTPUT_BYTES) {
      encoded = JSON.stringify({ ok: false, error: '插件返回结果超过 128 KiB 限制' })
    }
    if (child.exitCode == null && !child.stdin.destroyed) child.stdin.write(`RESULT ${id} ${encoded}\n`)
  }

  const handleCall = async (id: number, raw: string, list: boolean): Promise<void> => {
    try {
      if (closed) return
      const live = await runtime.listTaskTools()
      if (closed) return
      const allowed = tools.filter((tool) =>
        live.some(
          (current) =>
            current.name === tool.name && current.pluginId === tool.pluginId && current.toolName === tool.toolName
        )
      )
      if (list) {
        writeResult(id, { tools: allowed.map(publicTool) })
        return
      }
      const request = JSON.parse(raw) as { name?: unknown; arguments?: unknown }
      if (typeof request.name !== 'string' || !allowed.some((tool) => tool.name === request.name)) {
        writeResult(id, { ok: false, error: '工具未开放给当前任务' })
        return
      }
      const input = request.arguments ?? {}
      if (Buffer.byteLength(JSON.stringify(input), 'utf8') > MAX_INPUT_BYTES) {
        writeResult(id, { ok: false, error: '插件工具参数超过 64 KiB 限制' })
        return
      }
      writeResult(id, await runtime.invokeTaskTool(request.name, input))
    } catch {
      writeResult(id, list ? { tools: [] } : { ok: false, error: '插件调用请求无效或暂时不可用' })
    }
  }

  const port = await new Promise<number>((resolve, reject) => {
    let settled = false
    let buffer = ''
    const finish = (error?: unknown, value?: number): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (value == null) {
        child.kill()
        reject(error)
      } else {
        resolve(value)
      }
    }
    const abort = (): void => finish(signal?.reason)
    const timer = setTimeout(() => finish(new Error('Plugin bridge startup timed out')), options.timeoutMs ?? 8_000)
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const ready = /^PLUGIN_BRIDGE_READY (\d+)$/.exec(line)
        if (ready) finish(undefined, Number(ready[1]))
        const call = /^(CALL|LIST) (\d+) (.*)$/.exec(line)
        if (call) void handleCall(Number(call[2]), call[3], call[1] === 'LIST')
      }
    })
    child.once('error', () => finish(new Error('Plugin bridge failed to start')))
    child.once('exit', (code) => finish(new Error(`Plugin bridge exited early (code ${code ?? 'unknown'})`)))
    child.stdin.write(JSON.stringify({ host: listenHost, token }) + '\n', (error) => {
      if (error) finish(error)
    })
  })

  const close = (): Promise<void> => {
    signal?.removeEventListener('abort', close)
    return (closed ??= waitForExit(child, 2_000))
  }
  signal?.addEventListener('abort', close, { once: true })
  if (signal?.aborted) {
    await close()
    signal.throwIfAborted()
  }
  return {
    toolCount: tools.length,
    mcpServer: {
      name: TASK_PLUGIN_SERVER_NAME,
      command: WSL_PYTHON,
      args: ['-I', '-S', '-u', '-c', TASK_PLUGIN_GUEST_SCRIPT],
      env: [{ name: 'OPENAGENT_PLUGIN_BRIDGE_URL', value: `http://${listenHost}:${port}/p/${token}` }]
    },
    close
  }
}
