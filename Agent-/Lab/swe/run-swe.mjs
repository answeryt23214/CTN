/**
 * SWE 线整轮入口（官方 V2 锁定协议，容器化）。
 *
 * 每道题：起锁网 agent 容器（外网全断、只通模型端点、联网工具关闭）→ 探针先行 →
 * dsh 与 pi 各跑一遍（ctn pair，纯模型基线由 CTN 内部跑）→ 官方方式取补丁 →
 * 全新镜像重放补丁 + 官方 test.sh 判分 → 判分结果挂到提交上。
 *
 * 一题的两遍在同一台机器上前后脚跑，先后顺序逐题对调。每跑完一遍就把一行结果追加到
 * runs/<编号>/runs.jsonl，中途断了不会丢已完成的行。CTN 的 log/store 是课题要的
 * harness 差异度量，正式运行全部保留。
 *
 *   node run-swe.mjs --verify                 样本清单里预留的 10 道验证题
 *   node run-swe.mjs --indices 0,1,2          指定样本清单里的序号
 *   node run-swe.mjs --all                    全部 50 题
 *   可选：--harnesses dsh,pi  --run <编号>  --limit <题数>  --keep-containers  --keep-images  --cross-check
 *
 * 依赖：Docker Desktop 引擎、官方仓库克隆（默认在 CTN 同级目录 SWE-bench_Pro-os，
 * 可用 SWE_OFFICIAL_ROOT 覆盖）、运行时卷 ctn-agent-runtime（见 README-swe.md）。
 * dsh 要求 Node 24.9 以上，启动前会检查。
 */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnv, readInstance, readSample, runProcess, runsRoot, sweRoot } from "./swe-common.mjs";
import { resolveModelCall } from "./model-call.mjs";
import { MODEL_HOST, gradeOfficial, probeContainer, startAgentContainer, stopContainer } from "./container.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const labRoot = join(here, "..");
const agentRoot = join(here, "..", "..");
const ctn = join(agentRoot, "CTN");
const tsx = join(ctn, "node_modules", "tsx", "dist", "cli.mjs");
const ctnEntry = join(ctn, "ctn.ts");
const officialRoot = process.env.SWE_OFFICIAL_ROOT ?? join(here, "..", "..", "..", "..", "SWE-bench_Pro-os");
const proposerWrapper = join(here, "proposer-container.mjs");
const harnessVersions = { dsh: "dsh@0.2.2-rc.5", pi: "pi@1.8.0" };
const JUDGED_BY = "swe-bench-pro-v2-official@test.sh+patch-replay";

loadEnv();

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 24 || (major === 24 && minor < 9)) {
  fail(`dsh 需要 Node 24.9 以上，当前是 ${process.versions.node}。请用 D:\\node\\node.exe 启动本脚本。`);
}
if (!existsSync(join(officialRoot, "v2", "tasks"))) {
  fail(`找不到官方仓库 ${officialRoot}。克隆 https://github.com/scaleapi/SWE-bench_Pro-os 到 CTN 同级目录，或设 SWE_OFFICIAL_ROOT。`);
}
const engine = runProcess("docker", ["version", "--format", "{{.Server.Version}}"]);
if (engine.status !== 0) {
  fail("Docker 引擎没在运行，先启动 Docker Desktop。");
}

const sample = readSample();
const options = parseOptions(process.argv.slice(2));
const indices = options.indices ?? (options.verify ? sample.verify_indices : options.all ? sample.samples.map((_, index) => index) : null);
if (indices === null) {
  fail("需要 --verify、--indices <序号列表> 或 --all 之一");
}
const limit = options.limit ?? indices.length;
const chosen = indices.slice(0, limit);
const harnesses = options.harnesses ?? ["dsh", "pi"];
const runId = options.run ?? stamp();
const runDir = join(runsRoot, runId);
mkdirSync(runDir, { recursive: true });
const rowsFile = join(runDir, "runs.jsonl");

const modelCall = await resolveModelCall(join(labRoot, "dsh", "baseline-headless.yml"));
const ctnCommit = runProcess("git", ["rev-parse", "HEAD"], { cwd: ctn }).stdout.trim();
const officialCommit = runProcess("git", ["rev-parse", "HEAD"], { cwd: officialRoot }).stdout.trim();
// 官方 task.toml 的 agent 预算是 3000 秒（50 分钟），容器内 timeout 再提前 60 秒兜底。
const agentTimeoutS = Number(process.env.SWE_AGENT_TIMEOUT_S ?? 3000);

process.stderr.write(`运行编号 ${runId}，题目 ${chosen.length} 道，harness：${harnesses.join("、")}，模型 ${modelCall.model}（${modelCall.reasoningEffort}），每题预算 ${agentTimeoutS}s，判分用官方脚本\n`);

const baseEnv = {
  ...process.env,
  [modelCall.apiKeyEnv]: process.env[modelCall.apiKeyEnv] ?? "",
  SWE_AGENT_TIMEOUT_S: String(agentTimeoutS),
  SWE_PI_MODEL: `deepseek/${modelCall.model}`,
  SWE_PI_THINKING: modelCall.reasoningEffort,
};

for (let position = 0; position < chosen.length; position += 1) {
  const index = chosen[position];
  const brief = sample.samples[index];
  const instance = readInstance(brief.instance_id);
  const number = index + 1;
  const tag = `q${String(number).padStart(2, "0")}`;
  const order = position % 2 === 0 ? harnesses : [...harnesses].reverse();
  process.stderr.write(`[${position + 1}/${chosen.length}] ${tag} ${instance.repo}（${instance.repo_language}）先跑 ${order[0]}\n`);

  try {
    pullImage(instance.docker_image);
    const taskDir = join(officialRoot, "v2", "tasks", instance.instance_id);
    const taskFile = join(runDir, `${tag}-task.txt`);
    writeFileSync(taskFile, taskText(taskDir), "utf8");

    for (const harness of order) {
      const dir = join(runDir, `${tag}-${harness}`);
      const prevRow = existsSync(join(dir, "row.json")) ? JSON.parse(readFileSync(join(dir, "row.json"), "utf8")) : null;
      if (prevRow && prevRow.metrics.Ya !== null) {
        process.stderr.write(`  ${harness} 已有结果，跳过\n`);
        continue;
      }
      const outcome = await runOne({ tag, harness, dir, instance, taskDir, taskFile, retry: prevRow !== null });
      const row = outcome.row;
      purgeNullRow(instance.instance_id, harness);
      appendFileSync(rowsFile, `${JSON.stringify(row)}\n`);
      writeFileSync(join(dir, "row.json"), `${JSON.stringify(row, null, 2)}\n`);
      writeCtnSummary(outcome.pairRun, { question: tag, instance_id: instance.instance_id, harness, Ya: row.metrics.Ya, reason: row.notes.reason, commit: row.commit.proposer, finished_at: row.finished_at });
      process.stderr.write(`  ${harness}: Ya=${row.metrics.Ya}（${row.notes.reason}）Ytime=${row.metrics.Ytime} Ytok=${row.metrics.Ytok}\n`);
      // 纯模型那一遍每道题只判一次：两个 harness 的 pair 都会调用它，只取先跑的那一遍。
      if (outcome.acceptor !== null && harness === order[0]) {
        const bare = await judgeAcceptor({ instance, taskDir, acceptor: outcome.acceptor, dir: join(dir, "acceptor"), tag });
        appendFileSync(rowsFile, `${JSON.stringify(bare)}\n`);
        writeFileSync(join(dir, "acceptor", "row.json"), `${JSON.stringify(bare, null, 2)}\n`);
        writeCtnSummary(outcome.pairRun, { question: tag, instance_id: instance.instance_id, harness: "none", Ya: bare.metrics.Ya, reason: bare.notes.reason, commit: bare.commit.acceptor, finished_at: bare.finished_at });
        process.stderr.write(`  纯模型: Ya=${bare.metrics.Ya}（${bare.notes.reason}）\n`);
      }
    }

    // 磁盘策略：这一题两道 harness 都已拿到非 null 判分后，删除该题镜像。
    // 50 题镜像合计远超磁盘容量，必须拉一题、判完、删一题；要留镜像调试用 --keep-images。
    if (!options["keep-images"] && order.every((harness) => {
      const file = join(runDir, `${tag}-${harness}`, "row.json");
      if (!existsSync(file)) {
        return false;
      }
      try {
        return JSON.parse(readFileSync(file, "utf8")).metrics.Ya !== null;
      } catch {
        return false;
      }
    })) {
      const removed = runProcess("docker", ["image", "rm", "-f", instance.docker_image], { timeoutMs: 300_000 });
      process.stderr.write(`  已删除镜像（${removed.status === 0 ? "ok" : "失败"}），回收磁盘\n`);
    }
  } catch (caught) {
    // 单题失败（拉镜像/探针/判分等）记下来继续下一题，不拖垮整轮。
    const message = caught instanceof Error ? caught.message : String(caught);
    process.stderr.write(`  ${tag} 失败：${message}\n`);
    writeFileSync(join(runDir, `${tag}-error.txt`), `${new Date().toISOString()}\n${message}\n`);
  }
}

writeFileSync(join(runDir, "summary.json"), `${JSON.stringify({
  runId,
  domain: "swe-bench-pro",
  protocol: "swe-bench-pro-v2-locked",
  model: modelCall.model,
  reasoningEffort: modelCall.reasoningEffort,
  maxTokens: modelCall.maxTokens,
  ctnCommit,
  officialCommit,
  harnessVersions,
  judgedBy: JUDGED_BY,
  agentSeconds: agentTimeoutS,
  networkLock: { mode: "docker-internal-network+allowlist-forwarder", allow: [MODEL_HOST], webTools: "disabled" },
  rows: readFileSync(rowsFile, "utf8").replace(/^\uFEFF/u, "").split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line)),
}, null, 2)}\n`);
process.stderr.write(`结束。结果在 ${runDir}\n`);

/**
 * 说明.md 要求 log/<编号>/summary.json 是这一轮的对错汇总，log/summary.json 是最近一轮副本。
 * CTN 自身只写 report.txt，不写 summary.json，由跑题脚本补。按 pairRun 聚合、同题同 harness 覆盖。
 */
function writeCtnSummary(pairRun, entry) {
  const dir = join(ctn, "log", pairRun);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "summary.json");
  let list = [];
  if (existsSync(file)) { try { const p = JSON.parse(readFileSync(file, "utf8")); if (Array.isArray(p)) list = p; } catch { /* 重建 */ } }
  list = list.filter((e) => !(e.question === entry.question && e.harness === entry.harness));
  list.push(entry);
  list.sort((a, b) => String(a.question).localeCompare(String(b.question)) || String(a.harness).localeCompare(String(b.harness)));
  const body = `${JSON.stringify(list, null, 2)}\n`;
  writeFileSync(file, body);
  writeFileSync(join(ctn, "log", "summary.json"), body);
}

async function runOne({ tag, harness, dir, instance, taskDir, taskFile, retry }) {
  mkdirSync(dir, { recursive: true });
  const containerName = `ctn-agent-${runId}-${tag}-${harness}`.replace(/[^a-zA-Z0-9_.-]/g, "-");
  const agent = startAgentContainer(instance.docker_image, containerName);
  const baselineFile = join(dir, "baseline-untracked.txt");
  writeFileSync(baselineFile, `${(agent.untracked ?? []).join("\n")}\n`, "utf8");
  try {
    // 探针先行：外网必须全断、模型端点必须可达、git 历史里不能有修复提交。任何一项不过就停。
    let probe = probeContainer(agent.name, agent.repoDir, instance.instance_id);
    // 外网已断、仅模型端点暂时 000（转发器出口瞬时抖动）时，等 15 秒再探一次。
    if (!probe.ok && probe.network.externalReachable.length === 0 && probe.network.modelEndpoint === "000") {
      process.stderr.write("  模型端点瞬时不可达，15 秒后重探\n");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15_000);
      probe = probeContainer(agent.name, agent.repoDir, instance.instance_id);
    }
    writeFileSync(join(dir, "probe.json"), `${JSON.stringify(probe, null, 2)}\n`);
    if (!probe.ok) {
      throw new Error(`探针不过：外网可达 ${JSON.stringify(probe.network.externalReachable)}，模型端点 ${probe.network.modelEndpoint}，历史含修复提交 ${probe.git.goldInHistory}，remote ${JSON.stringify(probe.git.remotes)}`);
    }
    const patchFile = join(dir, "agent.patch");
    // 重跑时给运行编号加唯一后缀，避免 CTN store 里上一次失败尝试的同名分支冲突。
    const pairRun = retry ? `${runId}-${harness}-r${stamp()}` : `${runId}-${harness}`;
    const pairArgs = [
      "pair",
      "--question", String(sample.samples.findIndex((item) => item.instance_id === instance.instance_id) + 1),
      "--title", `${tag} ${instance.repo}`,
      "--task-file", taskFile,
      "--model-interface", modelCall.interfaceName,
      "--model", modelCall.model,
      "--base-url", modelCall.baseUrl,
      "--max-tokens", String(modelCall.maxTokens),
      "--reasoning-effort", modelCall.reasoningEffort,
      "--api-key-env", modelCall.apiKeyEnv,
      "--run", pairRun,
      "--", process.execPath, proposerWrapper,
    ];
    const started = Date.now();
    const pair = await runCtn(pairArgs, {
      ...baseEnv,
      SWE_CONTAINER: agent.name,
      SWE_HARNESS: harness,
      SWE_REPO_DIR: agent.repoDir,
      SWE_BASE_SHA: agent.baseSha,
      SWE_BASELINE_UNTRACKED: baselineFile,
      SWE_PATCH_OUT: patchFile,
      SWE_EVENT_OUT: join(dir, "events.jsonl"),
    });
    const agentSeconds = Math.round((Date.now() - started) / 1000);
    writeFileSync(join(dir, "ctn-pair.log"), pair.text, "utf8");

    let metrics = { Ytime: null, Ytok: null };
    let modelMs = null;
    if (existsSync(join(dir, "metrics.json"))) {
      const measured = JSON.parse(readFileSync(join(dir, "metrics.json"), "utf8"));
      metrics = { Ytime: measured.Ytime, Ytok: measured.Ytok };
      modelMs = measured.modelMs ?? null;
    }

    const notes = { reason: pair.error, patchBytes: 0, changedFiles: 0, agentSeconds, modelMs, image: instance.docker_image, YtimeCaliber: "wall-clock(ms)", container: agent.name, baseSha: agent.baseSha };
    let ya = null;
    if (pair.error.length > 0 && pair.proposer === "") {
      notes.reason = pair.error;
    } else if (!existsSync(patchFile) || readFileSync(patchFile, "utf8").trim() === "") {
      ya = 0;
      notes.reason = "empty_patch";
    } else {
      const checked = gradeOfficial({ image: instance.docker_image, taskDir, patchFile, outDir: join(dir, "grade"), name: `ctn-grade-${runId}-${tag}-${harness}`.replace(/[^a-zA-Z0-9_.-]/g, "-") });
      ya = checked.ya;
      notes.reason = checked.reason;
      notes.checkSeconds = checked.seconds;
      notes.patchBytes = statSync(patchFile).size;
      if (options["cross-check"]) {
        const legacy = checkPatch(instance, patchFile, join(dir, "check"));
        notes.crossCheck = { ya: legacy.ya, agrees: legacy.ya === ya, reason: legacy.notes.reason };
      }
    }
    if (existsSync(join(dir, "changed-files.txt"))) {
      notes.changedFiles = readFileSync(join(dir, "changed-files.txt"), "utf8").split("\n").filter((line) => line !== "").length;
    }
    if (pair.proposer !== "" && ya !== null) {
      await judgeCommit(pair.proposer, instance, ya);
    }
    // 审计逐行留档：无论有没有联网动作都挂上（全 0 也记），供事后逐行核对。
    const network = auditNetwork(join(dir, "events.jsonl"), instance);
    notes.network = network;

    const finished = new Date().toISOString();
    const factors = { X_a: { profile: modelCall.model, source: "deepseek-official" } };
    const commits = { harness: harnessVersions[harness], ctn: ctnCommit };
    const row = {
      run_id: runId,
      domain: "swe-bench-pro",
      question_id: instance.instance_id,
      harness,
      factors,
      metrics: { Ya: ya, Ytime: metrics.Ytime, Ytok: metrics.Ytok },
      judged_by: JUDGED_BY,
      commit: { ...commits, proposer: pair.proposer || null },
      finished_at: finished,
      notes,
    };
    const acceptor = pair.acceptor === "" ? null : { commit: pair.acceptor, answer: section(pair.text, "acceptor") };
    return { row, acceptor, pairRun };
  } finally {
    if (!options["keep-containers"]) {
      stopContainer(agent.name);
    }
  }
}

/** 纯模型那一遍：它看不到仓库，只能在回答里写出补丁。取出补丁去官方判分，取不出记 0 分。 */
async function judgeAcceptor({ instance, taskDir, acceptor, dir, tag }) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "answer.txt"), acceptor.answer, "utf8");
  const patch = extractPatch(acceptor.answer);
  const patchFile = join(dir, "acceptor.patch");
  writeFileSync(patchFile, patch, "utf8");
  let ya = 0;
  const notes = { network: { webToolCalls: 0, shellNetworkCalls: 0, upstreamLookup: false, goldSeen: false } };
  if (patch.trim() === "") {
    notes.reason = "no_patch_in_answer";
  } else {
    const checked = gradeOfficial({ image: instance.docker_image, taskDir, patchFile, outDir: join(dir, "grade"), name: `ctn-grade-${runId}-${tag}-acceptor`.replace(/[^a-zA-Z0-9_.-]/g, "-") });
    ya = checked.ya;
    notes.reason = checked.reason;
    notes.checkSeconds = checked.seconds;
  }
  if (acceptor.commit !== "") {
    await judgeCommit(acceptor.commit, instance, ya);
  }
  return {
    run_id: runId,
    domain: "swe-bench-pro",
    question_id: instance.instance_id,
    harness: "none",
    factors: { X_a: { profile: modelCall.model, source: "deepseek-official" } },
    metrics: { Ya: ya, Ytime: null, Ytok: null },
    judged_by: `${JUDGED_BY}+extract-from-answer`,
    commit: { harness: "none", ctn: ctnCommit, acceptor: acceptor.commit },
    finished_at: new Date().toISOString(),
    notes,
  };
}

/**
 * 翻一遍 agent 这一遍的操作记录，数出联网动作：
 * - webToolCalls：联网插件（搜索、抓取）的调用次数
 * - shellNetworkCalls：通过命令行联网的次数（curl、Python 网络库、拉取远端仓库等）
 * - upstreamLookup：是否访问过题目所属的原始仓库（GitHub 接口、原始文件地址）
 * - goldSeen：记录里是否出现过这道题修复提交的提交号
 */
function auditNetwork(eventFile, instance) {
  const out = { webToolCalls: 0, shellNetworkCalls: 0, upstreamLookup: false, goldSeen: false };
  if (!existsSync(eventFile)) {
    return out;
  }
  const gold = /([0-9a-f]{40})/.exec(instance.instance_id ?? "");
  const goldPrefix = gold === null ? "" : gold[1].slice(0, 12);
  const repo = String(instance.repo ?? "").toLowerCase();
  // git remote -v / remote add 是本地只读/配置命令，不联网，不能计入；ls-remote 才联网。
  const networkCommand = /(^|[;&]\s*)(?:(?:sudo|command)\s+)?(curl|wget|ssh|scp|rsync|ncat|telnet|nc|pip3?\s+install|npm\s+(i|install|publish)|yarn\s+add|pnpm\s+add|git\s+(fetch|pull|clone|ls-remote)|go\s+get|docker\s+pull|apt(-get)?\s+install|apk\s+add|brew\s+install)(\s|$)/;
  for (const line of readFileSync(eventFile, "utf8").split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const isCall = event.type === "tool_call" || event.type === "tool_execution_start";
    const isResult = event.type === "tool_result" || event.type === "tool_execution_end";
    if (!isCall && !isResult) {
      continue;
    }
    const tool = String(event.tool ?? event.toolName ?? "");
    const callText = isCall ? JSON.stringify(event.input ?? event.args ?? {}) : "";
    const isWebTool = isCall && /web|search|fetch|browse/i.test(tool);
    if (isWebTool) {
      out.webToolCalls += 1;
    }
    const isShellNetwork = isCall && networkCommand.test(callText);
    if (isShellNetwork) {
      out.shellNetworkCalls += 1;
    }
    // upstreamLookup 只在「联网动作」里计：联网工具调用，或命令本身是联网命令时参数里带代码托管地址。
    // 写代码/读本地文件时出现的 github import 路径或注释 URL 不算联网。
    const text = callText.toLowerCase();
    const hostHit = text.includes("api.github.com") || text.includes("raw.githubusercontent.com") || text.includes("jsdelivr.net")
      || (repo !== "" && text.includes(`github.com/${repo}`));
    if (hostHit && (isWebTool || isShellNetwork)) {
      out.upstreamLookup = true;
    }
    if (goldPrefix !== "" && text.includes(goldPrefix)) {
      out.goldSeen = true;
    }
  }
  return out;
}

function section(text, name) {
  const start = text.indexOf(`--- ${name}\n`);
  if (start < 0) {
    return "";
  }
  const body = text.slice(start + name.length + 5);
  const end = body.indexOf("\n--- ");
  return end < 0 ? body : body.slice(0, end);
}

/** 从自由文本里按顺序收出补丁：从 `diff --git` 开始，到第一行不像补丁的内容为止。 */
function extractPatch(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  let inside = false;
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      inside = true;
      out.push(line);
      continue;
    }
    if (!inside) {
      continue;
    }
    const isPatch = /^(index |new file mode |deleted file mode |old mode |new mode |similarity |rename |copy |Binary files |--- a\/|\+\+\+ b\/|@@ |[ +\\-]|No newline at end of file)/.test(line);
    if (isPatch && !(line.startsWith("--- ") && !line.startsWith("--- a/"))) {
      out.push(line);
      continue;
    }
    inside = false;
  }
  return `${out.join("\n")}\n`;
}

/** 自写判分器，只作交叉核对（--cross-check），正式分数以官方脚本为准。 */
function checkPatch(instance, patchFile, outDir) {
  const checked = runProcess("python", [join(here, "check_swe.py"), "--instance", instance.instance_id, "--patch", patchFile, "--out", outDir], { timeoutMs: 3_600_000 });
  const notes = {};
  if (checked.status === 0 && existsSync(join(outDir, "result.json"))) {
    const result = JSON.parse(readFileSync(join(outDir, "result.json"), "utf8"));
    notes.reason = result.reason ?? "passed";
    return { ya: result.Ya === 1 ? 1 : 0, notes };
  }
  notes.reason = `check_error: ${(checked.stderr || checked.stdout).trim().slice(-300)}`;
  return { ya: 0, notes };
}

async function judgeCommit(commit, instance, ya) {
  await runCtn(["judge", commit, "--assertion", `fail_to_pass ${JSON.parse(instance.fail_to_pass).length} 项全过且 pass_to_pass 不退化`, "--passed", ya === 1 ? "true" : "false"], baseEnv);
}

/** 重跑某题某 harness 时，清掉 runs.jsonl 里同题同 harness 的旧 null 行（基础设施失败的残留），避免重复。 */
function purgeNullRow(questionId, harness) {
  if (!existsSync(rowsFile)) {
    return;
  }
  const kept = readFileSync(rowsFile, "utf8").split("\n").filter((line) => line !== "").filter((line) => {
    try {
      const row = JSON.parse(line);
      return !(row.question_id === questionId && row.harness === harness && row.metrics.Ya === null);
    } catch {
      return true;
    }
  });
  writeFileSync(rowsFile, kept.length > 0 ? `${kept.join("\n")}\n` : "");
}

function pullImage(image) {
  const present = runProcess("docker", ["image", "inspect", "--format", "{{.Id}}", image]);
  if (present.status === 0) {
    return;
  }
  process.stderr.write("  本地没有这个镜像，开始拉取（需要 VPN），约十分钟\n");
  // VPN 偶发断流（EOF / TLS timeout），重试几次再放弃。
  let lastErr = "";
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const pulled = runProcess("docker", ["pull", image], { timeoutMs: 3_600_000 });
    if (pulled.status === 0) {
      return;
    }
    lastErr = pulled.stderr.trim().slice(-300);
    process.stderr.write(`  拉取第 ${attempt} 次失败：${lastErr}\n`);
    if (attempt < 3) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20_000);
    }
  }
  throw new Error(`拉取 ${image} 失败（已重试 3 次）：${lastErr}`);
}

/** 题目文本用官方仓库的 instruction.md 原文（含需求与接口说明），不另加说明。 */
function taskText(taskDir) {
  const file = join(taskDir, "instruction.md");
  if (!existsSync(file)) {
    throw new Error(`缺少官方题文：${file}`);
  }
  return readFileSync(file, "utf8").trim();
}

function runCtn(args, env) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [tsx, ctnEntry, "-C", ctn, ...args], {
      cwd: ctn,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      err += String(chunk);
      if (err.length > 20000) {
        err = err.slice(-20000);
      }
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      const pair = parsePair(out);
      if (code !== 0) {
        pair.error = `ctn ${args[0]} 以状态 ${code} 退出：${err.trim().slice(-500)}`;
        if (args[0] !== "pair") {
          process.stderr.write(`${pair.error}\n`);
          resolvePromise(pair);
          return;
        }
      }
      resolvePromise(pair);
    });
  });
}

function parsePair(text) {
  const lines = text.split(/\r?\n/);
  const acceptor = lines[0]?.startsWith("acceptor ") ? lines[0].slice("acceptor ".length) : "";
  const proposer = lines[1]?.startsWith("proposer ") ? lines[1].slice("proposer ".length) : "";
  return { text, acceptor, proposer, error: "" };
}

function parseOptions(argv) {
  const values = { harnesses: undefined, indices: undefined, verify: false, all: false, run: undefined, limit: undefined, "keep-containers": false, "keep-images": false, "cross-check": false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === "--verify") {
      values.verify = true;
    } else if (flag === "--all") {
      values.all = true;
    } else if (flag === "--keep-containers") {
      values["keep-containers"] = true;
    } else if (flag === "--keep-images") {
      values["keep-images"] = true;
    } else if (flag === "--cross-check") {
      values["cross-check"] = true;
    } else if (flag === "--harnesses") {
      values.harnesses = String(value).split(",").map((name) => name.trim()).filter((name) => name === "dsh" || name === "pi");
      index += 1;
    } else if (flag === "--indices") {
      values.indices = String(value).split(",").map((item) => Number(item.trim())).filter((item) => Number.isInteger(item) && item >= 0 && item < sampleLength());
      index += 1;
    } else if (flag === "--run") {
      values.run = value;
      index += 1;
    } else if (flag === "--limit") {
      values.limit = Number(value);
      index += 1;
    } else {
      fail(`不认识的参数 ${flag}`);
    }
  }
  if (values.harnesses !== undefined && values.harnesses.length === 0) {
    fail("--harnesses 里没有可用的名字，可选 dsh、pi");
  }
  return values;
}

function sampleLength() {
  return sample.samples.length;
}

function stamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}