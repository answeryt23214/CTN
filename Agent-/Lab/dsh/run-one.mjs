/**
 * 跑提交者这一边。启动 DeepSeek Harness，把看到的上下文、顺序和模型产出打成一行 JSON。
 * 由 ctn record 启动并记录题目。
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ctnRoot, internalDir, questionDir } from "../../CTN/file_system/location.ts";
import { zstdDecompressSync } from "node:zlib";
import { estimateContent } from "@deepseek-ai/dsh-token-meter/estimate";

const here = dirname(fileURLToPath(import.meta.url));
const mode = process.env.CTN_MODE;
const task = process.env.CTN_TASK;

loadEnv(join(here, "..", "..", ".env"));

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) await main();

async function main() {
  if (process.env.CTN_CHILD === "dsh") {
    process.stderr.write("DSH 原生事件由 intervention/runner/dsh.mjs 采集。\n");
    process.exit(0);
  }
  if (mode !== "proposer") {
    process.stderr.write("需要环境变量 CTN_MODE=proposer\n");
    process.exit(1);
  }
  if (task === undefined || task.length === 0) {
    process.stderr.write("需要环境变量 CTN_TASK\n");
    process.exit(1);
  }
  if (!process.env.CTN_ROOT) {
    process.stderr.write("需要环境变量 CTN_ROOT\n");
    process.exit(1);
  }
  const root = ctnRoot();
  const home = internalDir(root, "home");
  const profile = join(home, "profiles", "headless");
  mkdirSync(profile, { recursive: true });
  for (const name of ["cordis.yml", "cordis.patch.yml", "package.json", "pnpm-workspace.yaml"]) {
    const target = join(profile, name);
    if (!existsSync(target)) copyFileSync(join(here, "profiles", "headless", name), target);
  }
  const outcome = await runQuestion(task, mode, home);
  if (outcome.error.length > 0) {
    emit({ type: "error", message: outcome.error });
  }
  emit({ type: "answer", text: outcome.answer });
  const question = Number(process.env.CTN_QUESTION);
  if (outcome.log.length > 0 && Number.isSafeInteger(question) && question >= 1) {
    writeFileSync(join(questionDir(root, question), "log.jsonl"), outcome.log);
  }
}

function emit(record) {
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

function runQuestion(problem, runMode, sessionHome) {
  const work = join(internalDir(ctnRoot(), "work"), runMode);
  mkdirSync(work, { recursive: true });
  const calls = new Map();
  const order = [];
  let sessionId = "";
  let stepStarted = Date.now();
  let stepText = "";
  let answer = "";
  let error = "";

  return new Promise((resolve) => {
    const child = spawn(process.execPath, [
      join(here, "node_modules/@deepseek-ai/dsh/lib/bin.js"),
      "--profile", "headless",
      "--json",
      "--permission-mode", "workspace-write",
      "-",
    ], {
      cwd: work,
      env: {
        ...process.env,
        DSH_HOME: sessionHome,
        DSH_TELEMETRY_DISABLED: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      if (event.type === "session" && typeof event.sessionId === "string") {
        sessionId = event.sessionId;
        return;
      }
      if (event.type === "tool_call") {
        calls.set(event.callId, { tool: event.tool, at: Date.now() });
        return;
      }
      if (event.type === "tool_result") {
        const call = calls.get(event.callId);
        const tool = call?.tool || "tool";
        const timeMs = call ? Date.now() - call.at : null;
        const id = contextId(tool, order.length + 1);
        order.push(id);
        const text = typeof event.result === "string" ? event.result : JSON.stringify(event.result ?? "");
        emit({
          type: "context",
          id,
          plugin: tool,
          text,
          source: tool,
          timeMs,
          outputTokens: toolOutputTokens(text),
        });
        return;
      }
      if (event.type === "status" && event.phase === "step_start") {
        stepStarted = Date.now();
        stepText = "";
        return;
      }
      if (event.type === "text" && typeof event.text === "string") {
        stepText += event.text;
        answer = event.text;
        return;
      }
      if (event.type === "status" && event.phase === "step_end") {
        const outputTokens = typeof event.usage?.outputTokens === "number" ? event.usage.outputTokens : null;
        const timeMs = Date.now() - stepStarted;
        const assembled = readAssembledPrompt(sessionId);
        const contextOrder = order.join(",");
        const promptOrder = assembled === null ? "" : assembled.toolNames.join(",");
        const reported = { type: "order" };
        if (contextOrder.length > 0) {
          reported.contextOrder = contextOrder;
        }
        if (promptOrder.length > 0) {
          reported.promptOrder = promptOrder;
        }
        if (reported.contextOrder !== undefined || reported.promptOrder !== undefined) {
          emit(reported);
        }
        if (assembled !== null && assembled.text.length > 0) {
          emit({
            type: "system",
            plugin: "system-prompt",
            text: assembled.text,
          });
        }
        emit({
          type: "model",
          plugin: "llm",
          text: stepText,
          timeMs,
          outputTokens,
        });
        return;
      }
      if (event.type === "final" && typeof event.text === "string" && event.text.length > 0) {
        answer = event.text;
      }
      if (event.type === "error" && typeof event.message === "string") {
        error = event.message;
      }
    });
    child.stderr.on("data", (chunk) => {
      process.stderr.write(chunk);
    });
    child.stdin.write(problem);
    child.stdin.end();
    child.on("exit", () => {
      lines.close();
      const file = sessionId === "" ? null : findSessionFile(sessionId, sessionHome);
      const events = file === null ? [] : readSessionEvents(file);
      resolve({ answer, error, log: events.length === 0 ? "" : events.map((event) => JSON.stringify(event)).join("\n") + "\n" });
    });
  });
}

function contextId(tool, serial) {
  const name = String(tool).replace(/[^A-Za-z0-9._-]/g, "_") || "tool";
  return `${name}-${serial}`;
}

function toolOutputTokens(text) {
  return estimateContent([{ type: "text", text }]);
}

function readAssembledPrompt(sessionId) {
  if (sessionId === "") {
    return null;
  }
  const file = findSessionFile(sessionId, internalDir(ctnRoot(), "home"));
  if (file === null) {
    return null;
  }
  const events = readSessionEvents(file);
  const system = events.findLast((event) => event.type === "system/message");
  const header = events.findLast((event) => event.type === "request/header");
  const text = messageText(system?.data?.message?.content);
  const tools = header?.data?.header?.tools;
  if (text === "" && !Array.isArray(tools)) {
    return null;
  }
  const toolNames = Array.isArray(tools)
    ? tools.map((tool) => typeof tool.name === "string" ? tool.name : "").filter((name) => name !== "")
    : [];
  const schema = Array.isArray(tools)
    ? tools.map((tool) => {
      const name = typeof tool.name === "string" ? tool.name : "";
      const description = typeof tool.description === "string" ? tool.description : "";
      const parameters = tool.parameters === undefined ? "" : `\n${JSON.stringify(tool.parameters)}`;
      return `${name}\n${description}${parameters}`;
    }).join("\n\n")
    : "";
  const combined = schema === "" ? text : `${text}\n\n工具 schema:\n${schema}`;
  return { text: combined, toolNames };
}

export function readSessionLog(sessionHome) {
  const file = findAnySession(join(sessionHome, "sessions"));
  if (file === null) return "";
  const events = readSessionEvents(file);
  return events.length === 0 ? "" : events.map((event) => JSON.stringify(event)).join("\n") + "\n";
}

function findAnySession(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findAnySession(path);
      if (found !== null) return found;
    } else if (entry.name.includes("jsonl")) {
      return path;
    }
  }
  return null;
}

function findSessionFile(sessionId, sessionHome) {
  const root = join(sessionHome, "sessions");
  let workspaces;
  try {
    workspaces = readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const workspace of workspaces) {
    if (!workspace.isDirectory()) {
      continue;
    }
    const folder = sessionId.startsWith("session-") ? sessionId : `session-${sessionId}`;
    const dir = join(root, workspace.name, folder);
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    const file = names.find((name) => name.startsWith("session") && name.includes("jsonl"));
    if (file !== undefined) {
      return join(dir, file);
    }
  }
  return null;
}

function readSessionEvents(file) {
  const bytes = readFileSync(file);
  const text = file.endsWith(".zstd") ? decodeZstdJsonl(bytes) : bytes.toString("utf8");
  const events = [];
  for (const line of text.split(/\n/)) {
    if (line.trim() === "") {
      continue;
    }
    try {
      const event = JSON.parse(line);
      if (event !== null && typeof event === "object") {
        events.push(event);
      }
    } catch {
      // 文件头或未写完的一行
    }
  }
  return events;
}

function decodeZstdJsonl(buffer) {
  let text = "";
  for (const frame of scanZstdFrames(buffer)) {
    text += zstdDecompressSync(buffer.subarray(frame.start, frame.end)).toString("utf8");
  }
  return text;
}

function scanZstdFrames(buffer) {
  const frames = [];
  const magic = 4247762216;
  let offset = 0;
  while (offset < buffer.length) {
    const start = offset;
    if (buffer.length - offset < 4 || buffer.readUInt32LE(offset) !== magic) {
      break;
    }
    offset += 4;
    if (offset >= buffer.length) {
      break;
    }
    const descriptor = buffer.readUInt8(offset);
    offset += 1;
    const contentSizeFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 32) !== 0;
    const checksum = (descriptor & 4) !== 0;
    const dictionaryFlag = descriptor & 3;
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : (1 << contentSizeFlag);
    const headerBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
    if (buffer.length - offset < headerBytes) {
      break;
    }
    offset += headerBytes;
    let complete = true;
    for (;;) {
      if (buffer.length - offset < 3) {
        complete = false;
        break;
      }
      const blockHeader = buffer.readUIntLE(offset, 3);
      offset += 3;
      const lastBlock = (blockHeader & 1) !== 0;
      const blockType = (blockHeader >>> 1) & 3;
      const blockSize = blockHeader >>> 3;
      const payloadBytes = blockType === 1 ? 1 : blockSize;
      if (buffer.length - offset < payloadBytes) {
        complete = false;
        break;
      }
      offset += payloadBytes;
      if (lastBlock) {
        break;
      }
    }
    if (!complete) {
      break;
    }
    if (checksum) {
      if (buffer.length - offset < 4) {
        break;
      }
      offset += 4;
    }
    frames.push({ start, end: offset });
  }
  return frames;
}

function messageText(content) {
  if (!Array.isArray(content)) {
    return "";
  }
  return content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n");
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
