/**
 * SWE 线的 pi 适配器。由 ctn record 拉起，不导入 CTN。
 *
 * 环境变量和输出行与 Lab/dsh/run-one-swe.mjs 相同。
 * pi 以 --mode json 按行输出事件，这里翻译成 CTN 认的行。
 * 系统提示和工具顺序不在事件流里，运行结束后从本次会话的记录文件里读。
 */
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { gitDiff, loadEnv } from "../swe/swe-common.mjs";

const here = dirname(fileURLToPath(import.meta.url));
if (process.env.CTN_NATIVE === "1") {
  process.stderr.write("Pi 逐轮采集使用 intervention/runner/pi.mjs。\n");
  process.exit(0);
}
const mode = process.env.CTN_MODE;
const task = process.env.CTN_TASK;
const workspace = process.env.SWE_WORKSPACE;
const baseSha = process.env.SWE_BASE_SHA;
const patchOut = process.env.SWE_PATCH_OUT;
const eventOut = process.env.SWE_EVENT_OUT;
const model = process.env.SWE_PI_MODEL ?? "deepseek/deepseek-flash";
const thinking = process.env.SWE_PI_THINKING ?? "high";
const timeoutMs = Number(process.env.SWE_AGENT_TIMEOUT_S ?? 3600) * 1000;

loadEnv();

if (mode !== "proposer") {
  process.stderr.write("需要环境变量 CTN_MODE=proposer\n");
  process.exit(1);
}
if (task === undefined || task.length === 0) {
  process.stderr.write("需要环境变量 CTN_TASK\n");
  process.exit(1);
}
if (workspace === undefined || baseSha === undefined) {
  process.stderr.write("需要环境变量 SWE_WORKSPACE 和 SWE_BASE_SHA\n");
  process.exit(1);
}

const outcome = await runQuestion(task, workspace);
if (patchOut !== undefined) {
  mkdirSync(dirname(patchOut), { recursive: true });
  writeFileSync(patchOut, outcome.patch);
  writeFileSync(join(dirname(patchOut), "changed-files.txt"), `${outcome.changedFiles.join("\n")}\n`);
  writeFileSync(join(dirname(patchOut), "metrics.json"), `${JSON.stringify({
    Ytime: outcome.usage.Ytime || null,
    Ytok: outcome.usage.Ytok || null,
    modelMs: outcome.usage.modelMs || null,
    modelSteps: outcome.usage.steps,
    harness: "pi",
    harnessVersion: "1.8.0",
    piModel: model,
    thinking: thinking,
    answeredBy: outcome.modelInfo,
  })}\n`);
}
for (const line of outcome.records) {
  process.stdout.write(`${JSON.stringify(line)}\n`);
}
process.exit(0);

async function runQuestion(problem, work) {
  const runStart = Date.now();
  const records = [];
  const sessionRoot = join(here, "home", "sessions");
  const before = listSessions(sessionRoot);
  const rawPath = eventOut ?? join(work, "..", "events.jsonl");
  mkdirSync(dirname(rawPath), { recursive: true });
  const raw = [];
  let error = "";
  let answer = "";
  const contextOrder = [];
  let lastOrder = "";
  let serial = 0;
  let turnStartedAt = null;
  let modelInfo = null;
  const usage = { Ytime: 0, Ytok: 0, steps: 0, modelMs: 0 };

  const exitCode = await new Promise((resolve) => {
    const child = spawn(process.execPath, [
      join(here, "run.mjs"),
      "--mode", "json",
      "--model", model,
      "--thinking", thinking,
    ], {
      cwd: work,
      env: { ...process.env, PI_CODING_AGENT_DIR: join(here, "home") },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      error = `超过 ${Math.round(timeoutMs / 1000)} 秒，已终止`;
      child.kill();
    }, timeoutMs);
    let pending = "";
    child.stdout.on("data", (chunk) => {
      const text = pending + String(chunk);
      const parts = text.split("\n");
      pending = parts.pop();
      for (const part of parts) {
        const line = part.replace(/\r$/, "");
        raw.push(line);
        handle(line);
      }
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
      if (stderr.length > 20000) {
        stderr = stderr.slice(-20000);
      }
    });
    child.on("error", (caught) => {
      error = caught instanceof Error ? caught.message : String(caught);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (pending.trim() !== "") {
        raw.push(pending);
        handle(pending.replace(/\r$/, ""));
      }
      if (code !== 0 && error.length === 0) {
        error = `pi 以状态 ${code} 退出：${stderr.trim().slice(-500)}`;
      }
      resolve(code ?? 1);
    });
    child.stdin.write(problem);
    child.stdin.end();
  });

  writeFileSync(rawPath, `${raw.join("\n")}\n`);

  function handle(line) {
    if (line.trim() === "") {
      return;
    }
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    if (event.type === "tool_execution_end") {
      serial += 1;
      const tool = String(event.toolName ?? "tool");
      const id = `${tool.replace(/[^A-Za-z0-9._-]/g, "_")}-${serial}`;
      contextOrder.push(id);
      records.push({
        type: "context",
        id,
        plugin: tool,
        text: resultText(event.result),
        source: tool,
        timeMs: typeof event.durationMs === "number" ? event.durationMs : null,
      });
      return;
    }
    if (event.type === "message_start" && event.message?.role === "assistant") {
      turnStartedAt = Date.now();
      // order 必须在模型产出之前报：若拖到 agent_end 才报，它会成为最后一条 prepare
      // （order 不带 timeMs），CTN 的 meta.timeMs 就成 null、报表写「提交者 没有」。
      const co = contextOrder.join(",");
      if (co !== "" && co !== lastOrder) {
        records.push({ type: "order", contextOrder: co });
        lastOrder = co;
      }
      return;
    }
    if (event.type === "message_end" && event.message?.role === "assistant") {
      const text = (Array.isArray(event.message.content) ? event.message.content : [])
        .filter((block) => block?.type === "text" && typeof block.text === "string")
        .map((block) => block.text)
        .join("\n");
      // 耗时按适配器自己记的墙钟时间算：pi 的事件里不一定带可用的时间戳。
      const ended = Date.now();
      const timeMs = Number.isFinite(turnStartedAt) ? ended - turnStartedAt : null;
      records.push({
        type: "model",
        plugin: "llm",
        text,
        timeMs,
        outputTokens: typeof event.message.usage?.output === "number" ? event.message.usage.output : null,
      });
      if (typeof timeMs === "number") {
        usage.modelMs += timeMs;
      }
      if (typeof event.message.usage?.output === "number") {
        usage.Ytok += event.message.usage.output;
      }
      usage.steps += 1;
      if (text.length > 0) {
        answer = text;
      }
      if (event.message.stopReason === "error") {
        error = event.message.errorMessage ?? "模型请求失败";
      }
      modelInfo = {
        provider: event.message.provider ?? null,
        model: event.message.model ?? null,
        thinkingLevel: event.message.thinkingLevel ?? null,
      };
      return;
    }
    if (event.type === "agent_end") {
      // 不在此报 order：order 已在每次 message_start 报过，这里再报会让无耗时的 order 成为最后一条 prepare。
      return;
    }
    if (event.type === "auto_retry_end" && event.success === false) {
      error = event.finalError ?? error;
    }
  }

  // 不在收尾补 order：末轮模型之后新增的上下文模型没看到，不该进 order；
  // 且收尾补 order 会让无耗时的 order 成为最后一条 prepare，弄丢 CTN 耗时。
  const prompt = readSystemPrompt(sessionRoot, before);
  if (prompt !== null) {
    records.unshift({ type: "system", plugin: "system-prompt", text: prompt.text });
    if (prompt.toolNames.length > 0) {
      records.unshift({ type: "order", promptOrder: prompt.toolNames.join(",") });
    }
  } else {
    process.stderr.write("没有读到 pi 的系统提示，本次不交 system 行\n");
  }

  let patch = "";
  let changedFiles = [];
  try {
    ({ patch, changedFiles } = gitDiff(work, baseSha));
  } catch (caught) {
    error = `${error}${error.length > 0 ? "；" : ""}取补丁失败：${caught instanceof Error ? caught.message : String(caught)}`;
  }
  if (error.length > 0) {
    records.push({ type: "error", message: error });
  }
  records.push({ type: "answer", text: answer });
  // Ytime 统一为 agent 解题墙钟毫秒（进程起→止），模型步耗时和另存 modelMs 供对照。
  usage.Ytime = Date.now() - runStart;
  return { answer, error, patch, changedFiles, records, exitCode, model, thinking, modelInfo, toolCalls: contextOrder.length, usage };
}
function resultText(result) {
  if (typeof result === "string") {
    return result;
  }
  if (Array.isArray(result?.content)) {
    return result.content
      .filter((block) => block && typeof block.text === "string")
      .map((block) => block.text)
      .join("\n");
  }
  return result === undefined ? "" : JSON.stringify(result);
}

function listSessions(root) {
  const seen = new Map();
  let folders = [];
  try {
    folders = readdirSync(root, { recursive: true, withFileTypes: true });
  } catch {
    return seen;
  }
  for (const entry of folders) {
    if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      seen.set(join(entry.parentPath, entry.name), true);
    }
  }
  return seen;
}

/** pi 的会话记录里有一条 system 消息，里面有提示各段和工具声明。只认本次新产生的文件，取最新修改的那个。 */
function readSystemPrompt(root, before) {
  let newest = null;
  for (const file of listSessions(root).keys()) {
    if (before.has(file)) {
      continue;
    }
    const time = statSync(file).mtimeMs;
    if (newest === null || time > newest.time) {
      newest = { file, time };
    }
  }
  if (newest === null) {
    return null;
  }
  for (const line of readFileSync(newest.file, "utf8").split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const message = entry.message;
    if (entry.type !== "message" || message?.role !== "system") {
      continue;
    }
    const sections = message.sections ?? {};
    const parts = Object.keys(sections)
      .filter((key) => typeof sections[key] === "string" && sections[key].length > 0)
      .map((key) => sections[key]);
    const toolNames = (Array.isArray(message.toolsAdded) ? message.toolsAdded : [])
      .map((tool) => typeof tool?.name === "string" ? tool.name : "")
      .filter((name) => name !== "");
    if (parts.length === 0 && toolNames.length === 0) {
      continue;
    }
    return { text: parts.join("\n\n"), toolNames };
  }
  return null;
}
