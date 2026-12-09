/**
 * 跑提交者这一边。启动 DeepSeek Harness，把看到的上下文、顺序和模型产出打成一行 JSON。
 * 纯模型调用由 CTN 负责。题目由 CTN 自己记。不导入 CTN。由 ctn pair 拉起。
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import { estimateContent } from "@deepseek-ai/dsh-token-meter/estimate";

const here = dirname(fileURLToPath(import.meta.url));
const mode = process.env.CTN_MODE;
const task = process.env.CTN_TASK;

loadEnv(join(here, "..", "..", ".env"));

if (mode === "acceptor") {
  process.stderr.write("纯调用由 CTN 负责\n");
  process.exit(1);
}
if (mode !== "proposer") {
  process.stderr.write("需要环境变量 CTN_MODE=proposer\n");
  process.exit(1);
}
if (task === undefined || task.length === 0) {
  process.stderr.write("需要环境变量 CTN_TASK\n");
  process.exit(1);
}

const outcome = await runQuestion(task, mode);
if (outcome.error.length > 0) {
  emit({ type: "error", message: outcome.error });
}
emit({ type: "answer", text: outcome.answer });

function emit(record) {
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

function runQuestion(problem, runMode) {
  const work = join(here, "deepsearch-work", runMode);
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
      join(here, "run.mjs"),
      "--profile", "headless",
      "--json",
      "--permission-mode", "workspace-write",
      "-",
    ], {
      cwd: work,
      env: {
        ...process.env,
        DSH_HOME: here,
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
      resolve({ answer, error });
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
  const file = findSessionFile(sessionId);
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

function findSessionFile(sessionId) {
  const root = join(here, "sessions");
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
