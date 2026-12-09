/**
 * 循环 deepsearch 题目。每题把标准答案交给 ctn pair，由它给两遍打分。
 * 不导入 CTN。运行：node --experimental-strip-types run-deepsearch.mjs
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const agentRoot = join(here, "..", "..");
const ctn = join(agentRoot, "CTN");
const questionsPath = join(agentRoot, "Lab", "benchmark", "deepsearch_qa", "test", "deepsearch_qa.json");
const questionLimit = 1;
const tsx = join(ctn, "node_modules", "tsx", "dist", "cli.mjs");
const ctnEntry = join(ctn, "ctn.ts");
const runOne = join(here, "run-one.mjs");

const officialOrigin = "https://api.deepseek.com";
const defaultMessagesRoot = "https://api.deepseek.com/anthropic";
const defaultMaxTokens = 256000;
const efforts = ["off", "low", "high", "max"];

loadEnv(join(agentRoot, ".env"));

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}

async function main() {
  const runId = runStamp();
  const runLog = join(ctn, "log", runId);
  mkdirSync(runLog, { recursive: true });
  const modelCall = await resolveModelCall(readFileSync(join(here, "baseline-headless.yml"), "utf8"));
  const questions = JSON.parse(readFileSync(questionsPath, "utf8")).eval.slice(0, questionLimit);
  const summary = [];

  for (let index = 0; index < questions.length; index += 1) {
    const item = questions[index];
    const number = index + 1;
    process.stderr.write(`第 ${number} 题 ${item.problem_category}\n`);
    const taskFile = join(here, "deepsearch-work", `q${String(number).padStart(2, "0")}-task.txt`);
    mkdirSync(dirname(taskFile), { recursive: true });
    writeFileSync(taskFile, item.problem, "utf8");
    const pairArgs = [
      "pair",
      "--question", String(number),
      "--title", `第 ${number} 题 ${item.problem_category}`,
      "--task-file", taskFile,
      "--ground-truth", item.answer,
      "--model-interface", modelCall.interfaceName,
      "--model", modelCall.model,
      "--base-url", modelCall.baseUrl,
      "--max-tokens", String(modelCall.maxTokens),
      "--reasoning-effort", modelCall.reasoningEffort,
      "--api-key-env", modelCall.apiKeyEnv,
      "--run", runId,
    ];
    if (item.answer_type === "Set Answer") {
      pairArgs.push("--ground-truth-set");
    }
    pairArgs.push("--", process.execPath, "--experimental-strip-types", runOne);
    const pair = await runCtn(pairArgs);
    summary.push({
      question: number,
      category: item.problem_category,
      acceptor: pair.acceptor.length > 0 ? pair.acceptor : null,
      proposer: pair.proposer.length > 0 ? pair.proposer : null,
      acceptorPassed: pair.acceptorScore === "1" ? true : pair.acceptorScore === "0" ? false : null,
      proposerPassed: pair.proposerScore === "1" ? true : pair.proposerScore === "0" ? false : null,
    });
  }

  const conclusion = conclude(summary);
  const summaryText = `${JSON.stringify(conclusion, null, 2)}\n`;
  writeFileSync(join(runLog, "summary.json"), summaryText, "utf8");
  writeFileSync(join(ctn, "log", "summary.json"), summaryText, "utf8");
  const report = join(runLog, "report.txt");
  if (existsSync(report)) {
    copyFileSync(report, join(ctn, "log", "report.txt"));
  }
  process.stdout.write(summaryText);
}

function runStamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

async function resolveModelCall(profileText) {
  const selection = pluginConfig(profileText, "agent-default-model");
  const provider = selection.provider;
  const model = selection.model;
  if (provider !== "deepseek-official") {
    throw new Error(`headless 的 provider ${provider ?? ""} 没有对应的模型接口`);
  }
  if (model === undefined || model.length === 0) {
    throw new Error("agent-default-model 缺少 model");
  }
  const llm = pluginConfig(profileText, "llm-deepseek");
  const apiKeyEnv = llm.apiKeyEnv && llm.apiKeyEnv.length > 0 ? llm.apiKeyEnv : "DEEPSEEK_API_KEY";
  const baseUrl = messagesRoot(llm.baseURL);
  const reasoningEffort = effortOf(llm.thinking, llm.reasoningEffort);
  const configured = positiveInt(llm.maxTokens, "maxTokens") ?? defaultMaxTokens;
  const maxTokens = await listedMaxTokens(baseUrl, model, configured, process.env[apiKeyEnv]);
  return {
    interfaceName: "anthropic",
    model,
    baseUrl,
    maxTokens,
    reasoningEffort,
    apiKeyEnv,
  };
}

function messagesRoot(configured) {
  const raw = configured && configured.length > 0 ? configured : process.env.DEEPSEEK_BASE_URL;
  const baseUrl = raw && raw.length > 0 ? raw : defaultMessagesRoot;
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error(`base_url 无法解析: ${baseUrl}`);
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("base_url 必须是不带凭据、查询或片段的 HTTP(S) 根地址");
  }
  return baseUrl.replace(/\/+$/u, "");
}

function effortOf(thinking, reasoningEffort) {
  if (thinking !== undefined && thinking !== "enabled" && thinking !== "disabled") {
    throw new Error(`thinking 只能是 enabled 或 disabled，收到 ${thinking}`);
  }
  if (reasoningEffort !== undefined && !efforts.includes(reasoningEffort)) {
    throw new Error(`reasoningEffort 只能是 off、low、high、max，收到 ${reasoningEffort}`);
  }
  if (thinking === "disabled") {
    if (reasoningEffort !== undefined && reasoningEffort !== "off") {
      throw new Error("thinking 为 disabled 时 reasoningEffort 只能是 off");
    }
    return "off";
  }
  return reasoningEffort ?? "high";
}

function positiveInt(value, name) {
  if (value === undefined || value.length === 0) {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} 必须是正整数`);
  }
  return parsed;
}

async function listedMaxTokens(baseUrl, model, cap, apiKey) {
  if (new URL(baseUrl).origin !== officialOrigin || apiKey === undefined || apiKey.length === 0) {
    return cap;
  }
  try {
    const response = await fetch(`${officialOrigin}/models`, {
      headers: { "x-api-key": apiKey },
      redirect: "error",
    });
    if (!response.ok) {
      return cap;
    }
    const body = await response.json();
    const rows = Array.isArray(body?.data) ? body.data : [];
    const row = rows.find((item) => item !== null && typeof item === "object" && item.id === model);
    const listed = row?.max_output_tokens;
    if (typeof listed === "number" && Number.isSafeInteger(listed) && listed > 0) {
      return Math.min(cap, listed);
    }
    return cap;
  } catch {
    return cap;
  }
}

function pluginConfig(text, id) {
  const config = {};
  let active = false;
  let found = false;
  let inConfig = false;
  for (const line of text.split(/\r?\n/)) {
    const idLine = line.match(/^- id:\s*(.+?)\s*$/);
    if (idLine) {
      if (active) {
        return config;
      }
      active = unquote(idLine[1]) === id;
      found = found || active;
      inConfig = false;
      continue;
    }
    if (!active) {
      continue;
    }
    if (/^  config:\s*$/.test(line)) {
      inConfig = true;
      continue;
    }
    if (!line.startsWith("    ")) {
      if (line.trim() !== "" && !line.trim().startsWith("#")) {
        inConfig = false;
      }
      continue;
    }
    if (!inConfig) {
      continue;
    }
    const field = line.match(/^    ([A-Za-z0-9_]+):\s*(.*)$/);
    if (field === null) {
      continue;
    }
    const value = field[2].trim();
    if (value === "" || value === "|" || value === ">" || value.startsWith("[") || value.startsWith("{")) {
      continue;
    }
    config[field[1]] = unquote(value);
  }
  if (!found) {
    throw new Error(`baseline-headless.yml 没有 ${id}`);
  }
  return config;
}

function unquote(value) {
  const text = value.trim();
  if ((text.startsWith("'") && text.endsWith("'")) || (text.startsWith("\"") && text.endsWith("\""))) {
    return text.slice(1, -1);
  }
  return text;
}

function runCtn(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [tsx, ctnEntry, "-C", ctn, ...args], {
      stdio: ["ignore", "pipe", "inherit"],
      windowsHide: true,
    });
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += String(chunk);
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code !== 0) {
        reject(new Error(`ctn ${args[0]} 退出 ${code}`));
        return;
      }
      resolve(parsePair(out));
    });
  });
}

function parsePair(text) {
  const lines = text.split(/\r?\n/);
  const acceptor = lines[0]?.startsWith("acceptor ") ? lines[0].slice("acceptor ".length) : "";
  const proposer = lines[1]?.startsWith("proposer ") ? lines[1].slice("proposer ".length) : "";
  const acceptorScore = scoreValue(lines[2], "acceptor-score");
  const proposerScore = scoreValue(lines[3], "proposer-score");
  return { acceptor, proposer, acceptorScore, proposerScore };
}

function scoreValue(line, label) {
  if (line === undefined || !line.startsWith(label)) {
    return "";
  }
  return line.slice(label.length).trim();
}

function conclude(rows) {
  return {
    questions: rows.length,
    acceptorPassed: rows.filter((row) => row.acceptorPassed === true).length,
    proposerPassed: rows.filter((row) => row.proposerPassed === true).length,
    note: "acceptorPassed 是纯模型对上标准答案的题数，proposerPassed 是插件那遍对上的题数。不能由此说是某一个插件导致答对或答错。",
    rows,
  };
}

function loadEnv(file) {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#") || !trimmed.includes("=")) {
      continue;
    }
    const mark = trimmed.indexOf("=");
    const key = trimmed.slice(0, mark).trim();
    let value = trimmed.slice(mark + 1).trim();
    if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}
