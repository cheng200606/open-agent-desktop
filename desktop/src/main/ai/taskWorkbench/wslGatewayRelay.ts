/**
 * One Python relay per session, on the WSL-facing Windows interface. The
 * upstream credential stays in the relay and never enters the guest.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import { isIPv4 } from 'node:net'

const RELAY_SCRIPT = String.raw`
import http.client, json, sys, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        return

    def _reject(self, code):
        self.send_response(code)
        self.send_header("Content-Length", "0")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True

    def _proxy(self):
        endpoint = {"GET": "/models", "POST": "/chat/completions"}[self.command]
        if self.path != self.prefix + endpoint:
            return self._reject(403)
        if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) > 1:
            return self._reject(400)
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self._reject(400)
        if size < 0 or size > 32 * 1024 * 1024 or (self.command == "GET" and size):
            return self._reject(413)
        body = self.rfile.read(size) if size else None
        headers = {"Connection": "close", "Content-Type": "application/json",
                   "Accept": "application/json, text/event-stream"}
        if self.api_key:
            headers["Authorization"] = "Bearer " + self.api_key
        target = self.target_url
        conn_cls = http.client.HTTPSConnection if target.scheme == "https" else http.client.HTTPConnection
        conn = conn_cls(target.hostname, target.port, timeout=180)
        try:
            conn.request(self.command, target.path.rstrip("/") + endpoint, body=body, headers=headers)
            response = conn.getresponse()
            if 300 <= response.status < 400:
                return self._reject(502)
            self.send_response(response.status)
            for key in ("Content-Type", "Content-Length", "Content-Encoding", "Retry-After"):
                value = response.getheader(key)
                if value is not None:
                    self.send_header(key, value)
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            while True:
                chunk = response.read1(16_384)
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
        except Exception:
            self._reject(502)
        finally:
            conn.close()

    do_GET = _proxy
    do_POST = _proxy

def main():
    settings = json.loads(sys.stdin.buffer.readline())
    Handler.prefix = "/r/" + settings["token"]
    Handler.api_key = settings.get("apiKey")
    Handler.target_url = urlsplit(settings["target"])
    with ThreadingHTTPServer((settings["host"], 0), Handler) as server:
        def parent_closed():
            sys.stdin.buffer.read(1)
            server.shutdown()

        threading.Thread(target=parent_closed, daemon=True).start()
        print("RELAY_READY %d" % server.server_address[1], flush=True)
        server.serve_forever(poll_interval=0.2)

if __name__ == "__main__":
    main()
`

export interface GatewayRelayHandle {
  readonly baseUrl: string
  close(): Promise<void>
}

export interface StartGatewayRelayOptions {
  readonly pythonPath: string
  readonly targetUrl: string
  readonly listenHost: string
  readonly apiKey?: string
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
    child.kill()
  })
}

export async function startGatewayRelay(options: StartGatewayRelayOptions): Promise<GatewayRelayHandle> {
  const { signal, listenHost, targetUrl, apiKey } = options
  signal?.throwIfAborted()
  const target = new URL(targetUrl)
  if (!isIPv4(listenHost) || listenHost === '0.0.0.0' || !['https:', 'http:'].includes(target.protocol)
    || target.username || target.password || target.search || target.hash || /[\r\n]/.test(apiKey ?? '')) {
    throw new Error('Invalid relay configuration')
  }

  const token = crypto.randomBytes(24).toString('hex')
  const env = options.env ?? process.env
  const child = spawn(options.pythonPath, ['-I', '-S', '-u', '-c', RELAY_SCRIPT], {
    env: { SystemRoot: env.SystemRoot, WINDIR: env.WINDIR, PATH: env.PATH },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore']
  })
  const port = await new Promise<number>((resolve, reject) => {
    let settled = false
    let stdout = ''
    const finish = (error?: unknown, value?: number) => {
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
    const abort = () => finish(signal?.reason)
    const timer = setTimeout(() => finish(new Error('Gateway relay startup timed out')), options.timeoutMs ?? 8_000)
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout = (stdout + chunk).slice(-512)
      const match = /RELAY_READY (\d+)\s/.exec(stdout)
      if (match) finish(undefined, Number(match[1]))
    })
    child.on('error', () => finish(new Error('Gateway relay failed to start')))
    child.once('exit', (code) => finish(new Error('Gateway relay exited early (code ' + code + ')')))
    child.stdin.on('error', () => finish(new Error('Gateway relay configuration pipe closed')))
    // Keep the pipe open. EOF also stops the helper if the parent process crashes.
    child.stdin.write(JSON.stringify({ host: listenHost, token, target: targetUrl, apiKey }) + '\n')
  })
  let closed: Promise<void> | null = null
  return {
    baseUrl: 'http://' + listenHost + ':' + port + '/r/' + token,
    close() {
      return (closed ??= waitForExit(child, 2_000))
    }
  }
}

/** Finds a usable Windows Python 3 interpreter for the relay helper. */
export async function findRelayPython(options: {
  explicit?: string
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
}): Promise<string | null> {
  const env = options.env ?? process.env
  const candidates = [
    options.explicit?.trim(),
    env.CS_TASK_WORKBENCH_RELAY_PYTHON?.trim(),
    'python',
    'python3'
  ].filter((item): item is string => Boolean(item))
  for (const candidate of candidates) {
    options.signal?.throwIfAborted()
    const ok = await new Promise<boolean>((resolve) => {
      let settled = false
      const done = (value: boolean) => {
        if (settled) return
        settled = true
        resolve(value)
      }
      let child: ChildProcess
      try {
        child = spawn(candidate, ['--version'], {
          signal: options.signal,
          env,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe']
        })
      } catch {
        done(false)
        return
      }
      const timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
          // ignore
        }
        done(false)
      }, 3_000)
      child.once('error', () => {
        clearTimeout(timer)
        done(false)
      })
      child.once('exit', (code) => {
        clearTimeout(timer)
        done(code === 0)
      })
    })
    options.signal?.throwIfAborted()
    if (ok) return candidate
  }
  return null
}
