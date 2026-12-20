import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { connectAcpStdio } from "../desktop/packages/agent-runtime-acp/dist/v1.mjs";
import { hermesCli } from "../desktop/packages/agent-runtime-hermes-acp/dist/cli.mjs";
import { dshCli } from "../desktop/packages/agent-runtime-deepseek-harness-acp/dist/cli.mjs";
import { hermesAcpAdapter } from "../desktop/packages/agent-runtime-hermes-acp/dist/adapter.mjs";
import { dshAcpAdapter } from "../desktop/packages/agent-runtime-deepseek-harness-acp/dist/adapter.mjs";
const [name, run] = process.argv.slice(2),
  h = name === "hermes",
  cli = h ? hermesCli : dshCli;
if (!["hermes", "dsh"].includes(name) || !/^\w+$/.test(run)) throw Error("args");
const root = path.resolve(import.meta.dirname, "../.m1"),
  base = path.join(root, name + "-" + run),
  cwd = path.join(base, "work"),
  home = path.join(base, "config");
fs.mkdirSync(base);
for (const p of [cwd, home]) fs.mkdirSync(p);
const local = run.startsWith("q"),
  model = local ? "qwen2.5-7b" : "deepseek-v4.1-flash",
  url = local ? "http://127.0.0.1:18541/v1" : "http://127.0.0.1:8787/v1";
const files = {
  "a.md": "- [ ] Check invoice 842\n- [x] Archive 011\n- [ ] Review quote 317\n",
  "b.md": "- [ ] Schedule demo 625\n",
};
for (const [f, v] of Object.entries(files)) fs.writeFileSync(path.join(cwd, f), v);
const env = {};
for (const [k, v] of Object.entries(process.env))
  if (
    /^(path|pathext|systemroot|windir|comspec|temp|tmp|localappdata|appdata|programfiles|programdata|userprofile|systemdrive|number_of_processors|processor_architecture)$/i.test(
      k,
    )
  )
    env[k] = v;
Object.assign(env, {
  HERMES_GIT_BASH_PATH: "D:/ProfessionalSoftware/Git/Git/bin/bash.exe",
  HERMES_HOME: home,
  DSH_HOME: home,
  DSH_PERMISSION_MODE: run.includes("deny") ? "read-only" : "workspace-write",
  M1_KEY: "local",
  OPENAI_API_KEY: "local",
  OPENAI_BASE_URL: url,
  PYTHONUTF8: "1",
  NO_PROXY: "127.0.0.1,localhost",
});
const args = [...cli.args];
if (h)
  fs.writeFileSync(
    path.join(home, "config.yaml"),
    JSON.stringify({
      model: {
        provider: "custom",
        default: model,
        base_url: url,
        api_key: "local",
        api_mode: "chat_completions",
      },
      platform_toolsets: { acp: ["file", "no_mcp"] },
      agent: { max_turns: 10 },
      memory: { memory_enabled: false, user_profile_enabled: false },
    }),
  );
else {
  const patch = path.join(base, "patch.yml");
  fs.writeFileSync(
    patch,
    JSON.stringify([
      { id: "acp", config: { provider: "workbuddy", model } },
      {
        id: "llm-pi-ai",
        config: {
          providers: {
            workbuddy: {
              apiKeyEnv: "M1_KEY",
              displayName: "WorkBuddy",
              api: "openai-completions",
              baseURL: url,
              models: [
                {
                  id: model,
                  name: model,
                  contextWindow: 128000,
                  maxTokens: 4096,
                  reasoningEfforts: false,
                },
              ],
            },
          },
        },
      },
    ]),
  );
  args.unshift(path.join(root, "dsh/node_modules/@deepseek-ai/dsh/lib/bin.js"));
  args.push("--patch", patch);
}
const start = Date.now(),
  log = (type, data) => {
    const row = { ms: Date.now() - start, type, data };
    fs.appendFileSync(path.join(base, "events.jsonl"), JSON.stringify(row) + "\n");
    console.log(type, JSON.stringify(data)?.slice(0, 170));
  };
const child = spawn(h ? path.join(root, "h314/Scripts/hermes.exe") : process.execPath, args, {
  cwd,
  env,
  windowsHide: true,
});
child.stderr.pipe(fs.createWriteStream(path.join(base, "stderr.log")));
child.on("exit", (code) => {
  log("exit", code);
  if (run.includes("crash")) client.close(new Error("ACP process exited"));
});
const client = connectAcpStdio(child.stdin, child.stdout, {
  backendId: cli.id,
  clientInfo: { name: "cherry-m1", version: "1" },
  harness: h ? hermesAcpAdapter : dshAcpAdapter,
  closeAndJoin: async () => child.kill(),
  report: (e) => log("error", String(e)),
  callbacks: {
    permission: async (p) => {
      const a = p.options.find((o) => o.kind === "allow_once");
      if (
        !run.includes("deny") &&
        a &&
        p.toolCall.title === "Approve edit: " + path.join(cwd, "report.md")
      ) {
        log("approved", "report.md");
        return { outcome: { outcome: "selected", optionId: a.optionId } };
      }
      log("denied", [p.toolCall.title, p.options.map((o) => o.kind)]);
      const reject = p.options.find((o) => o.kind === "reject_once");
      return {
        outcome: reject
          ? { outcome: "selected", optionId: reject.optionId }
          : { outcome: "cancelled" },
      };
    },
  },
  events: new Proxy(
    {
      opened: () => {},
      tool: (id, p) => log("tool", [id, p.title, p.status, p.kind]),
      content: (kind, b) => {
        if (kind === "text" && b.text) fs.appendFileSync(path.join(base, "answer.txt"), b.text);
      },
    },
    { get: (o, k) => o[k] ?? (() => {}) },
  ),
});
const timer = setTimeout(() => {
  log("timeout", true);
  child.kill();
  process.exit(2);
}, 900000);
try {
  const agent = await client.initialize();
  log("init", agent.response.agentInfo);
  const s = await agent.create({ cwd, mcpServers: [] }, async () => {});
  log("session", true);
  const text =
    "Use only file read and write tools in the current directory. Read a.md and b.md. Create report.md containing only unchecked tasks, one per line, prefixed with source filename and colon then space. Omit checkbox markers. Preserve order. No shell. Reply DONE when saved.";
  if (run.includes("crash"))
    setTimeout(() => {
      log("kill", true);
      child.kill();
    }, 400);
  if (run.includes("cancel")) setTimeout(async () => log("interrupt", await s.interrupt?.()), 450);
  const result = await s.acp.runPrompt({ inputId: "m1", content: [{ type: "text", text }] });
  log("end", result.stopReason ?? result.kind);
  const read = (f) =>
    fs.existsSync(path.join(cwd, f)) ? fs.readFileSync(path.join(cwd, f), "utf8") : null;
  log("check", {
    correct:
      read("report.md")?.trim().replaceAll("\r", "") ===
      "a.md: Check invoice 842\na.md: Review quote 317\nb.md: Schedule demo 625",
    unchanged: Object.entries(files).every(([f, v]) => read(f) === v),
    files: fs.readdirSync(cwd),
  });
} catch (e) {
  log("failure", String(e));
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
  await client.shutdown().catch(() => {});
  child.kill();
}
