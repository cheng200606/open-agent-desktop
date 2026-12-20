import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
const dir = path.resolve(import.meta.dirname, "../.m1");
const hash = (data) => createHash("sha256").update(data).digest("hex");
const input = [
  "- [ ] Check invoice 842\n- [x] Archive 011\n- [ ] Review quote 317\n",
  "- [ ] Schedule demo 625\n",
];
const expected = input
  .flatMap((v, i) =>
    v
      .split("\n")
      .filter((l) => l.startsWith("- [ ] "))
      .map((l) => "ab"[i] + ".md: " + l.slice(6)),
  )
  .join("\n");
const rows = [];
for (const folder of fs.readdirSync(dir)) {
  const base = path.join(dir, folder),
    file = path.join(base, "events.jsonl");
  if (!fs.existsSync(file)) continue;
  const events = fs.readFileSync(file, "utf8").trim().split("\n").map(JSON.parse);
  const event = (t) => events.find((e) => e.type === t);
  const work = path.join(base, "work"),
    names = fs.readdirSync(work).sort(),
    report = path.join(work, "report.md");
  const same = input.every((v, i) => {
    const f = path.join(work, "ab"[i] + ".md");
    return fs.existsSync(f) && hash(fs.readFileSync(f)) === hash(v);
  });
  const valid =
    fs.existsSync(report) &&
    fs.readFileSync(report, "utf8").trim().replaceAll("\r\n", "\n") === expected;
  const final = event("check") ?? event("failure") ?? event("timeout");
  const status = !final
    ? "incomplete"
    : final.type !== "check"
      ? final.type
      : folder.includes("deny") || folder.includes("cancel") || folder === "hermes-r1"
        ? same && names.join() === "a.md,b.md"
          ? "no-write"
          : "unexpected-change"
        : same && valid && names.join() === "a.md,b.md,report.md"
          ? "pass"
          : "fail";
  rows.push({
    folder,
    status,
    sessionMs: event("session")?.ms,
    totalMs: final?.ms,
    taskMs: final && event("session") ? final.ms - event("session").ms : null,
    approved: events.filter((e) => e.type === "approved").length,
    denied: events.filter((e) => e.type === "denied").length,
    inputsIntact: same,
    reportValid: valid,
    tasksAndSources: fs.existsSync(report) && fs.readFileSync(report, "utf8").trim().replaceAll("\r\n","\n").replaceAll(": - [ ] ",": ")===expected,

    interrupt: event("interrupt")?.data?.status,
    failure: event("failure")?.data?.slice(0,200),
    files: names.join(),
    stop: event("end")?.data,
  });
}
fs.writeFileSync(path.join(import.meta.dirname, "results.json"), JSON.stringify(rows, null, 2));
console.table(
  rows.map(({ folder, status, sessionMs, taskMs, approved, denied }) => ({
    folder,
    status,
    sessionMs,
    taskMs,
    approved,
    denied,
  })),
);

