/**
 * Windows-side HTTP relay used by Hermes inside WSL.
 *
 * WSL cannot reach services bound to Windows 127.0.0.1, and Electron/Node listeners are
 * blocked by the host firewall on this machine. A small standard-library Python process
 * is used instead because Python already has an inbound allow rule. The relay binds an
 * ephemeral port and only serves a random per-session secret path prefix.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const RELAY_SCRIPT = String.raw`
import argparse, http.client, json, sys, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    prefix = ""
    target_url = None
    lock = threading.Lock()

    def log_message(self, fmt, *args):
        return

    def _send_text(self, status, text):
        data = text.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)
        self.close_connection = True

    def _proxy(self):
        parsed = urlsplit(self.path)
        if not (parsed.path == self.prefix or parsed.path.startswith(self.prefix + "/")):
            self._send_text(403, "forbidden")
            return
        rest = parsed.path[len(self.prefix):] or "/"
        if parsed.query:
            rest += "?" + parsed.query
        target = self.target_url
        base_path = target.path.rstrip("/")
        target_path = (base_path + rest) or "/"

        body = None
        length = self.headers.get("Content-Length")
        if length is not None:
            try:
                size = int(length)
            except ValueError:
                self._send_text(400, "bad content-length")
                return
            body = self.rfile.read(size) if size > 0 else b""
        elif self.headers.get("Transfer-Encoding", "").lower() == "chunked":
            self._send_text(411, "chunked request bodies are not supported")
            return

        skip = {
            "host", "connection", "proxy-connection", "keep-alive", "transfer-encoding",
            "te", "trailer", "upgrade", "proxy-authorization", "content-length",
        }
        headers = {}
        for key, value in self.headers.items():
            if key.lower() not in skip:
                headers[key] = value
        headers["Host"] = target.netloc
        headers["Connection"] = "close"
        if body is not None:
            headers["Content-Length"] = str(len(body))

        conn_cls = http.client.HTTPSConnection if target.scheme == "https" else http.client.HTTPConnection
        conn = conn_cls(target.hostname, target.port or (443 if target.scheme == "https" else 80), timeout=180)
        try:
            conn.request(self.command, target_path, body=body, headers=headers)
            response = conn.getresponse()
            self.send_response(response.status, response.reason)
            resp_length = response.getheader("Content-Length")
            resp_chunked = (response.getheader("Transfer-Encoding") or "").lower() == "chunked"
            for key, value in response.getheaders():
                low = key.lower()
                if low in {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
                           "te", "trailer", "upgrade", "transfer-encoding", "content-length"}:
                    continue
                self.send_header(key, value)
            if resp_length is not None and not resp_chunked:
                self.send_header("Content-Length", resp_length)
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            while True:
                chunk = response.read(4096)
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
        except Exception:
            try:
                self._send_text(502, "upstream request failed")
            except Exception:
                pass
        finally:
            try:
                conn.close()
            except Exception:
                pass

    do_GET = _proxy
    do_POST = _proxy
    do_PUT = _proxy
    do_PATCH = _proxy
    do_DELETE = _proxy
    do_OPTIONS = _proxy

class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--listen-host", default="0.0.0.0")
    parser.add_argument("--listen-port", type=int, default=0)
    parser.add_argument("--token", required=True)
    parser.add_argument("--target", required=True)
    args = parser.parse_args()
    target = urlsplit(args.target)
    if target.scheme not in ("http", "https") or not target.hostname:
        print("invalid target url", file=sys.stderr)
        sys.exit(2)
    Handler.prefix = "/r/" + args.token
    Handler.target_url = target
    server = Server((args.listen_host, args.listen_port), Handler)
    print("RELAY_READY %d" % server.server_address[1], flush=True)
    try:
        server.serve_forever(poll_interval=0.2)
    except KeyboardInterrupt:
        pass

if __name__ == "__main__":
    main()
`

export interface GatewayRelayHandle {
  readonly port: number
  readonly token: string
  readonly baseUrlForWsl: (wslHost: string) => string
  close(): Promise<void>
}

export interface StartGatewayRelayOptions {
  readonly pythonPath: string
  readonly targetUrl: string
  readonly scriptPath: string
  readonly env?: NodeJS.ProcessEnv
  readonly timeoutMs?: number
}

function ensureRelayScript(scriptPath: string): void {
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true })
  let current: string | undefined
  try {
    current = fs.readFileSync(scriptPath, 'utf8')
  } catch {
    // write below
  }
  if (current !== RELAY_SCRIPT) fs.writeFileSync(scriptPath, RELAY_SCRIPT, 'utf8')
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode != null || child.killed) {
      resolve()
      return
    }
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // ignore
      }
      finish()
    }, timeoutMs)
    child.once('exit', finish)
    try {
      child.kill()
    } catch {
      finish()
    }
  })
}

export async function startGatewayRelay(options: StartGatewayRelayOptions): Promise<GatewayRelayHandle> {
  ensureRelayScript(options.scriptPath)
  const token = crypto.randomBytes(24).toString('hex')
  const child = spawn(
    options.pythonPath,
    [
      options.scriptPath,
      '--listen-host',
      '0.0.0.0',
      '--listen-port',
      '0',
      '--token',
      token,
      '--target',
      options.targetUrl
    ],
    {
      env: options.env ?? process.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  )
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = `${stderr}${chunk.toString('utf8')}`.slice(-4000)
  })
  const port = await new Promise<number>((resolve, reject) => {
    let settled = false
    let stdout = ''
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        child.kill()
      } catch {
        // ignore
      }
      reject(new Error(`Gateway relay did not become ready in time. ${stderr.trim()}`.trim()))
    }, options.timeoutMs ?? 8_000)
    const finish = (error?: Error, value?: number) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(value!)
    }
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
      const match = /RELAY_READY (\d+)/.exec(stdout)
      if (match) finish(undefined, Number(match[1]))
    })
    child.once('error', (error) => finish(new Error(`Gateway relay failed to start: ${error.message}`)))
    child.once('exit', (code) => {
      finish(new Error(`Gateway relay exited early (code ${code ?? 'unknown'}). ${stderr.trim()}`.trim()))
    })
  })
  child.on('error', () => {})
  let closed: Promise<void> | null = null
  return {
    port,
    token,
    baseUrlForWsl: (wslHost: string) => `http://${wslHost}:${port}/r/${token}`,
    close() {
      if (!closed) closed = waitForExit(child, 2_000)
      return closed
    }
  }
}

/** Finds a usable Windows Python 3 interpreter for the relay helper. */
export async function findRelayPython(options: {
  explicit?: string
  env?: NodeJS.ProcessEnv
}): Promise<string | null> {
  const env = options.env ?? process.env
  const candidates = [
    options.explicit?.trim(),
    env.CS_TASK_WORKBENCH_RELAY_PYTHON?.trim(),
    'python',
    'python3'
  ].filter((item): item is string => Boolean(item))
  for (const candidate of candidates) {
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
    if (ok) return candidate
  }
  return null
}

export { RELAY_SCRIPT }