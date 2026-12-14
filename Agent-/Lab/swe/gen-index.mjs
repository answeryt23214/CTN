/**
 * 给某轮运行生成 INDEX.md：qNN → 仓库/语言 + 各 harness 的 Ya/Ytime/Ytok + 证据路径。
 * 用法：node gen-index.mjs <runId>
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const runId = process.argv[2];
if (!runId) {
  process.stderr.write("用法：node gen-index.mjs <runId>\n");
  process.exit(1);
}
const runDir = join(here, "runs", runId);
const sample = JSON.parse(readFileSync(join(here, "sample.json"), "utf8"));
const rows = readFileSync(join(runDir, "runs.jsonl"), "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l));

const byInstance = new Map();
for (const row of rows) {
  if (!byInstance.has(row.question_id)) {
    byInstance.set(row.question_id, []);
  }
  byInstance.get(row.question_id).push(row);
}
const indexOf = new Map(sample.samples.map((s, i) => [s.instance_id, i]));

const lines = [`# 运行索引 ${runId}`, "",
  "每道题三遍：纯模型（none，CTN 内部基线，无工具无仓库）、dsh、pi。Ya=官方判分 0/1，Ytime=agent 墙钟毫秒，Ytok=输出 token。",
  "逐题证据在 `qNN-<harness>/`（row.json / agent.patch / metrics.json / grade/ / probe.json / events.jsonl）。",
  "CTN 的 harness 差异度量在 `Agent-/CTN/log/<runId>-<harness>/report.txt`，两边回答在 store 分支 `<runId>-<harness>-qNN-{acceptor,proposer}`。", "",
  "| 题号 | 仓库 | 语言 | 纯模型 Ya | dsh Ya | dsh Ytime/Ytok | pi Ya | pi Ytime/Ytok |",
  "|---|---|---|---|---|---|---|---|"];

const ordered = [...byInstance.entries()].sort((a, b) => (indexOf.get(a[0]) ?? 0) - (indexOf.get(b[0]) ?? 0));
for (const [instanceId, group] of ordered) {
  const idx = indexOf.get(instanceId);
  const brief = sample.samples[idx];
  const tag = `q${String(idx + 1).padStart(2, "0")}`;
  const get = (h) => group.find((r) => r.harness === h);
  const none = get("none"), dsh = get("dsh"), pi = get("pi");
  const cell = (r) => r ? `${r.metrics.Ya ?? "—"}` : "—";
  const metric = (r) => r && r.metrics.Ytime != null ? `${r.metrics.Ytime}/${r.metrics.Ytok}` : "—";
  lines.push(`| ${tag} | ${brief.repo} | ${brief.repo_language} | ${cell(none)} | ${cell(dsh)} | ${metric(dsh)} | ${cell(pi)} | ${metric(pi)} |`);
}
lines.push("");
writeFileSync(join(runDir, "INDEX.md"), `${lines.join("\n")}\n`, "utf8");
process.stdout.write(`已生成 ${join(runDir, "INDEX.md")}（${ordered.length} 题）\n`);