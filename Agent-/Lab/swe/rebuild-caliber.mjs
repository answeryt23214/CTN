/**
 * 回填/重建脚本（不跑题，只修已有产物的口径）：
 * 1) 审计逐行化：用修正后的正则（git remote 不算联网）对每题 events.jsonl 重算，挂到 notes.network（全 0 也记）。
 * 2) 旧 Ytime 打标签：验证轮旧行的 Ytime 是模型步耗时和，记 notes.modelMs 与 notes.YtimeCaliber，待重跑统一为墙钟。
 * 3) CTN summary 以 runs.jsonl 重建：question 用 qNN（sample 下标+1），根 log/summary.json 为全部 harness+none 并集。
 * 用法：node rebuild-caliber.mjs <runId>
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const lab = dirname(here);
const ctn = join(dirname(lab), "CTN");
const runId = process.argv[2] ?? "verify-20261210";
const runDir = join(here, "runs", runId);
const rowsFile = join(runDir, "runs.jsonl");
const sample = JSON.parse(readFileSync(join(here, "sample.json"), "utf8"));
const qOf = new Map(sample.samples.map((s, i) => [s.instance_id, `q${String(i + 1).padStart(2, "0")}`]));

// 与 run-swe.mjs auditNetwork 保持一致的修正版正则：git remote -v/add 为本地命令，不计联网。
const networkCommand = /(^|[;&]\s*)(?:(?:sudo|command)\s+)?(curl|wget|ssh|scp|rsync|ncat|telnet|nc|pip3?\s+install|npm\s+(i|install|publish)|yarn\s+add|pnpm\s+add|git\s+(fetch|pull|clone|ls-remote)|go\s+get|docker\s+pull|apt(-get)?\s+install|apk\s+add|brew\s+install)(\s|$)/;
function audit(eventFile, instance) {
  const out = { webToolCalls: 0, shellNetworkCalls: 0, upstreamLookup: false, goldSeen: false };
  if (!existsSync(eventFile)) return out;
  const gold = /([0-9a-f]{40})/.exec(instance.instance_id ?? "");
  const goldPrefix = gold === null ? "" : gold[1].slice(0, 12);
  const repo = String(instance.repo ?? "").toLowerCase();
  for (const line of readFileSync(eventFile, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    const isCall = e.type === "tool_call" || e.type === "tool_execution_start";
    const isResult = e.type === "tool_result" || e.type === "tool_execution_end";
    if (!isCall && !isResult) continue;
    const tool = String(e.tool ?? e.toolName ?? "");
    const callText = isCall ? JSON.stringify(e.input ?? e.args ?? {}) : "";
    const isWebTool = isCall && /web|search|fetch|browse/i.test(tool);
    if (isWebTool) out.webToolCalls += 1;
    const isShellNetwork = isCall && networkCommand.test(callText);
    if (isShellNetwork) out.shellNetworkCalls += 1;
    const text = callText.toLowerCase();
    const hostHit = text.includes("api.github.com") || text.includes("raw.githubusercontent.com") || text.includes("jsdelivr.net")
      || (repo !== "" && text.includes(`github.com/${repo}`));
    if (hostHit && (isWebTool || isShellNetwork)) out.upstreamLookup = true;
    if (goldPrefix !== "" && text.includes(goldPrefix)) out.goldSeen = true;
  }
  return out;
}

const rows = readFileSync(rowsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const byInstance = new Map(sample.samples.map((s) => [s.instance_id, s]));
for (const row of rows) {
  const tag = qOf.get(row.question_id) ?? row.question_id;
  row.notes ??= {};
  if (row.harness === "none") {
    row.notes.network = { webToolCalls: 0, shellNetworkCalls: 0, upstreamLookup: false, goldSeen: false };
  } else {
    const ev = join(runDir, `${tag}-${row.harness}`, "events.jsonl");
    row.notes.network = audit(ev, byInstance.get(row.question_id) ?? {});
    // 旧验证轮 Ytime 为模型步耗时和：留档 modelMs 并打口径标签，墙钟值待重跑填充。
    if (runId === "verify-20261210" && row.notes.YtimeCaliber === undefined && row.metrics.Ytime !== null) {
      row.notes.modelMs = row.metrics.Ytime;
      row.notes.YtimeCaliber = "model-step-sum(旧口径,待重跑统一为墙钟ms)";
    }
  }
}
writeFileSync(rowsFile, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
// 逐题证据里的 row.json 与 runs.jsonl 保持一致（审计字段重算后同步）。
for (const row of rows) {
  if (row.harness === "none") continue;
  const tag = qOf.get(row.question_id) ?? row.question_id;
  const file = join(runDir, `${tag}-${row.harness}`, "row.json");
  if (existsSync(file)) writeFileSync(file, `${JSON.stringify(row, null, 2)}\n`);
}

// 重建 CTN summary：按 base pairRun 聚合最终行；none 归到首个 harness(dsh)。
const byRun = {};
for (const row of rows) {
  const tag = qOf.get(row.question_id) ?? row.question_id;
  const pr = row.harness === "none" ? `${runId}-dsh` : `${runId}-${row.harness}`;
  const list = (byRun[pr] ??= []);
  const entry = { question: tag, instance_id: row.question_id, harness: row.harness, Ya: row.metrics.Ya, reason: row.notes.reason, commit: row.commit.proposer || row.commit.acceptor, finished_at: row.finished_at };
  const i = list.findIndex((e) => e.question === entry.question && e.harness === entry.harness);
  if (i >= 0) list[i] = entry; else list.push(entry);
}
const all = [];
for (const [pr, list] of Object.entries(byRun)) {
  list.sort((a, b) => a.question.localeCompare(b.question) || a.harness.localeCompare(b.harness));
  const dir = join(ctn, "log", pr); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "summary.json"), JSON.stringify(list, null, 2) + "\n");
  all.push(...list);
}
all.sort((a, b) => a.question.localeCompare(b.question) || a.harness.localeCompare(b.harness));
writeFileSync(join(ctn, "log", "summary.json"), JSON.stringify(all, null, 2) + "\n");
console.log(`回填 ${rows.length} 行审计；重建 ${Object.keys(byRun).length} 个 base summary，根 summary ${all.length} 条`);