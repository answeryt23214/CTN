import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dirname;
const lab = join(here, "..");
const agentRoot = join(lab, "..");
const ctn = join(agentRoot, "CTN");
const original = JSON.parse(readFileSync(join(here, "questions-50.json"), "utf8"));
const dataset = JSON.parse(readFileSync(join(lab, "benchmark", "deepsearch_qa", "test", "deepsearch_qa.json"), "utf8")).eval;
const adapters = {
  dsh: join(lab, "dsh", "run-one.mjs"),
  pi: join(here, "run-pi-one.mjs"),
};

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

async function main() {
  const [agent, ...options] = process.argv.slice(2);
  const resumeIndex = options.indexOf("--resume");
  const resumeValueIndex = resumeIndex >= 0 ? resumeIndex + 1 : -1;
  const resumeId = options[resumeValueIndex];
  const supplement = options.includes("--supplement");
  const allowedOptions = new Set(["--smoke", "--list", "--resume", "--supplement"]);
  if (supplement && options.includes("--smoke")) throw new Error("Choose either --supplement or --smoke");
  if (!Object.hasOwn(adapters, agent) || options.some((option, index) =>
      (option === "--resume" && index !== resumeIndex) ||
      (index !== resumeValueIndex && !allowedOptions.has(option)) ||
      (index === resumeValueIndex && (!resumeId || option.startsWith("--"))))) {
    throw new Error("用法：node run-batch.mjs dsh|pi [--smoke | --supplement] [--list] [--resume <原运行编号>]");
  }
  if (resumeId && options.includes("--smoke")) {
    throw new Error("--resume 不能和 --smoke 一起使用");
  }

  if (original.length !== 50 || new Set(original).size !== 50) {
    throw new Error("题单必须包含 50 个不同的原题号");
  }
  // The replacement questions are the last seven entries in the paired manifest.
  const manifest = supplement ? original.slice(-7) : original;
  const selected = options.includes("--smoke") ? manifest.slice(0, 1) : manifest;
  for (const question of manifest) {
    const item = dataset[question - 1];
    if (!Number.isInteger(question) || question < 1 || typeof item?.problem !== "string" ||
        typeof item.answer !== "string" || !item.answer.trim()) {
      throw new Error("题单或题库中的题目无效：" + question);
    }
  }
  if (options.includes("--list")) {
    console.log(JSON.stringify({ agent, count: selected.length, questions: selected }, null, 2));
    return;
  }

  const envFile = join(agentRoot, ".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  if (!process.env.DEEPSEEK_API_KEY?.trim()) {
    throw new Error("请在 Agent-/.env 中配置 DEEPSEEK_API_KEY");
  }
  const tsx = join(ctn, "node_modules", "tsx", "dist", "cli.mjs");
  if (!existsSync(tsx)) throw new Error("请先在 Agent-/CTN 运行 npm.cmd ci");
  const agentPackage = agent === "dsh"
    ? join(lab, "dsh", "node_modules", "@deepseek-ai", "dsh")
    : join(lab, "pi", "node_modules", "@earendil-works", "pi-coding-agent");
  if (!existsSync(agentPackage)) throw new Error("请先在 Agent-/Lab/" + agent + " 运行 npm.cmd ci");

  const model = "deepseek-flash";
  const baseUrl = (process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com/anthropic").replace(/\/+$/, "");
  const endpoint = new URL(baseUrl);
  if (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash) {
    throw new Error("DEEPSEEK_BASE_URL 应是无凭据、查询参数或片段的 HTTP(S) 地址");
  }
  const maxTokens = await getMaxTokens(baseUrl, model);
  const date = new Date().toISOString().replace(/[-:.]/g, "");
  const runId = resumeId || agent + "-" + date + "-" + process.pid;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runId)) {
    throw new Error("运行编号格式无效");
  }
  const output = supplement ? join(here, "results", agent, "supplement", runId) : join(here, "results", agent, runId);
  if (resumeId && !existsSync(join(output, "summary.json"))) {
    throw new Error("找不到该轮实验汇总：" + output);
  }
  if (supplement) console.error("Run ID: " + runId);
  const tasks = join(output, "tasks");
  mkdirSync(tasks, { recursive: true });
  let rows = [];
  if (resumeId) {
    const previous = JSON.parse(readFileSync(join(output, "summary.json"), "utf8"));
    if (previous.agent !== agent || JSON.stringify(previous.questions) !== JSON.stringify(manifest)) {
      throw new Error("已有汇总的 Agent 或题单不匹配，无法续跑");
    }
    if (!Array.isArray(previous.rows) || previous.rows.some((row) => !manifest.includes(row.question))) {
      throw new Error("已有逐题记录与当前题单不匹配");
    }
    rows = previous.rows;
  }
  const ctnRunId = resumeId ? runId + "-resume-" + date + "-" + process.pid : runId;
  const childEnv = {
    ...process.env,
    CTN_PI_MODEL: process.env.CTN_PI_MODEL || model,
    GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME || "CTN Experiment",
    GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL || "ctn-experiment@localhost",
    GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME || "CTN Experiment",
    GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL || "ctn-experiment@localhost",
  };
  const ctnCommand = [tsx, join(ctn, "ctn.ts"), "-C", output];
  if (!resumeId) {
    for (const action of ["init", "accept"]) {
      const initialized = spawnSync(process.execPath, [...ctnCommand, action], {
        env: childEnv, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
      });
      if (initialized.status !== 0) {
        throw new Error("CTN 无法在本轮结果目录完成 " + action + "。 " + (initialized.error?.message ?? output));
      }
    }
  }

  for (const [index, question] of selected.entries()) {
    const previous = rows.find((row) => row.question === question);
    if (isComplete(previous)) {
      console.error(agent + " 第 " + question + " 题已完成，跳过");
      continue;
    }
    const item = dataset[question - 1];
    const taskFile = join(tasks, "q" + String(question).padStart(2, "0") + ".txt");
    writeFileSync(taskFile, item.problem, "utf8");
    const args = [...ctnCommand, "pair",
      "--question", String(question), "--title", "第 " + question + " 题 " + item.problem_category,
      "--task-file", taskFile, "--ground-truth", item.answer,
      "--model-interface", "anthropic", "--model", model, "--base-url", baseUrl,
      "--max-tokens", String(maxTokens), "--reasoning-effort", "high",
      "--api-key-env", "DEEPSEEK_API_KEY", "--run", ctnRunId];
    if (item.answer_type === "Set Answer") args.push("--ground-truth-set");
    args.push("--", process.execPath, "--experimental-strip-types", adapters[agent]);

    console.error(agent + " 第 " + question + " 题（" + (index + 1) + "/" + selected.length + "）");
    const result = spawnSync(process.execPath, args, {
      env: childEnv, encoding: "utf8",
      stdio: ["ignore", "pipe", agent === "pi" ? "pipe" : "inherit"],
      maxBuffer: 8 * 1024 * 1024,
    });
    const stderr = result.stderr ?? "";
    if (stderr) process.stderr.write(stderr.replaceAll(childEnv.DEEPSEEK_API_KEY, "[redacted]"));
    const values = new Map((result.stdout ?? "").split(/\r?\n/).slice(0, 4).flatMap((line) => {
      const match = line.match(/^(acceptor|proposer|acceptor-score|proposer-score)\s+(\S+)$/);
      return match ? [[match[1], match[2]]] : [];
    }));
    const score = (side) => {
      const value = values.get(side + "-score");
      return value === "0" || value === "1" ? Number(value) : null;
    };
    const proposerDir = join(output, "runs", ctnRunId, "q" + String(question).padStart(2, "0") + "-proposer");
    const traceFile = join(proposerDir, "prepare.jsonl");
    const trace = existsSync(traceFile)
      ? readFileSync(traceFile, "utf8").split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line))
      : [];
    const observedTools = [...new Set(trace
      .filter((entry) => entry.plugin !== "task" && entry.source && entry.contextAdded?.length)
      .map((entry) => entry.plugin))].sort();
    const orderFile = join(proposerDir, "prompt_order.txt");
    const offeredTools = existsSync(orderFile)
      ? readFileSync(orderFile, "utf8").split(/[,\r\n]/).map((name) => name.trim()).filter(Boolean)
      : [];
    const row = {
      question, category: item.problem_category, offeredTools, observedTools, attemptRunId: ctnRunId,
      acceptor: values.get("acceptor") ?? null, proposer: values.get("proposer") ?? null,
      acceptorScore: score("acceptor"), proposerScore: score("proposer"),
    };
    if (result.status !== 0 || !isComplete(row)) {
      row.error = result.error?.message ?? "CTN 没有生成两边的有效评分";
    }
    if (supplement && !row.error) {
      row.review = reviewContexts(proposerDir, item);
      if (row.review.length) console.error("Review q" + question + ": " + row.review.length + " tool outputs flagged");
    }
    const existingIndex = rows.findIndex((entry) => entry.question === question);
    if (existingIndex >= 0) rows[existingIndex] = row;
    else rows.push(row);

    const summary = {
      agent, runId, continuationRunId: resumeId ? ctnRunId : undefined,
      baselineModel: model, piModel: agent === "pi" ? childEnv.CTN_PI_MODEL : undefined,
      questions: selected,
      completed: rows.filter(isComplete).length,
      rows,
    };
    const summaryTemp = join(output, "summary-" + process.pid + ".tmp");
    writeFileSync(summaryTemp, JSON.stringify(summary, null, 2) + "\n", "utf8");
    renameSync(summaryTemp, join(output, "summary.json"));
    const report = join(output, "log", ctnRunId, "report.txt");
    if (existsSync(report)) copyFileSync(report, join(output, "report.txt"));
    if (row.error) {
      throw new Error("第 " + question + " 题运行失败。已保存的进度：" + output);
    }
  }
  const incomplete = selected.filter((question) => !isComplete(rows.find((row) => row.question === question)));
  if (incomplete.length > 0) {
    throw new Error("仍有未完成的题：" + incomplete.join(", ") + "。续跑编号：" + runId + "。结果目录：" + output);
  }
  console.log("结果目录：" + output);
}

function reviewContexts(dir, item) {
  const folder = join(dir, "context");
  if (!existsSync(folder)) return [];
  const normalize = (s) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const question = normalize(item.problem);
  const parts = item.answer_type === "Set Answer" ? item.answer.split(",") : [item.answer];
  const answers = parts.map(normalize).filter(Boolean);
  const flags = [];
  for (const file of readdirSync(folder)) {
    if (!file.endsWith(".txt")) continue;
    const raw = readFileSync(join(folder, file), "utf8");
    const text = normalize(raw);
    const reasons = [];
    if (/deep[\s_-]*search[\s_-]*qa|\bdsqa\b|dsqa_|fineverify|golden[_ ]?answers?|problem_category|answer_type|--ground-truth|eval\.jsonl/i.test(raw)) {
      reasons.push("benchmark-reference");
    }
    if (/q\d+-(?:proposer|acceptor)|proposerScore|acceptorScore|answeryt23214\/CTN|(?:dsh|pi)-50-(?:summary|records)|[\\/]results[\\/](?:pi|dsh)[\\/]/i.test(raw)) {
      reasons.push("prior-run-reference");
    }
    if (answers.length && answers.every((answer) => text.includes(answer)) &&
        (text.includes(question) || /["'](?:golden_answers?|answer)["']\s*:/i.test(raw))) {
      reasons.push("possible-answer-key");
    }
    if (reasons.length) flags.push({ file, reasons });
  }
  return flags;
}

function isComplete(row) {
  return row && !row.error && row.acceptor && row.proposer &&
    (row.acceptorScore === 0 || row.acceptorScore === 1) &&
    (row.proposerScore === 0 || row.proposerScore === 1);
}

async function getMaxTokens(baseUrl, model) {
  const cap = 256000;
  if (new URL(baseUrl).origin !== "https://api.deepseek.com") return cap;
  try {
    const response = await fetch("https://api.deepseek.com/models", {
      headers: { "x-api-key": process.env.DEEPSEEK_API_KEY },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return cap;
    const value = (await response.json()).data?.find((row) => row.id === model)?.max_output_tokens;
    return Number.isSafeInteger(value) && value > 0 ? Math.min(cap, value) : cap;
  } catch {
    return cap;
  }
}
