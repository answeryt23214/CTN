import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ctnRoot, questionDir } from "../../CTN/file_system/location.ts";
import observe from "../intervention/runner/pi.mjs";

const source = fileURLToPath(import.meta.url);

if (process.argv[1] && resolve(process.argv[1]) === source) {
  try {
    runQuestion();
  } catch (error) {
    console.log(JSON.stringify({ type: "error", message: error.message }));
    console.error(error.message);
    process.exitCode = 1;
  }
}

function runQuestion() {
  const task = process.env.CTN_TASK;
  const model = process.env.CTN_PI_MODEL;
  if (!task?.trim() || !model) throw new Error("缺少 CTN_TASK 或 CTN_PI_MODEL，请从 run-batch.mjs 启动");
  const temporaryRoot = resolve(tmpdir());
  const scratch = mkdtempSync(join(temporaryRoot, "ctn-pi-"));
  const trace = join(scratch, "context.jsonl");
  try {
    const pi = join(import.meta.dirname, "..", "pi", "run.mjs");
    const result = spawnSync(process.execPath, [pi, "--mode", "json", "--no-session",
      "--provider", "deepseek", "--model", model, "--thinking", "high", "--extension", source,
      "--", task], {
      cwd: scratch,
      env: { ...process.env, CTN_PI_TRACE: trace },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
    });
    const stderr = (result.stderr ?? "").trim();
    const stdoutTail = (result.stdout ?? "").trim().slice(-1000);
    if (result.error) throw new Error("Pi 启动或执行失败：" + result.error.message);
    const events = (result.stdout ?? "").split(/\r?\n/).flatMap((line) => {
      if (!line.startsWith("{")) return [];
      return [JSON.parse(line)];
    });
    const completion = events.findLast((event) => event.type === "agent_end");
    const final = completion?.messages?.findLast((message) => message.role === "assistant");
    const answer = textOf(final?.content);
    if (result.status !== 0 || !answer.trim() || ["error", "aborted"].includes(final?.stopReason)) {
      const diagnostic = stderr || stdoutTail;
      const secret = process.env.DEEPSEEK_API_KEY;
      const safe = diagnostic && secret ? diagnostic.replaceAll(secret, "[redacted]") : diagnostic;
      throw new Error("Pi 未返回有效答案。" + (safe ? " " + safe.slice(0, 300) : " 检查 Pi 的模型和密钥配置。"));
    }
    if (!existsSync(trace)) throw new Error("Pi 未生成上下文记录，请检查观察扩展是否成功加载");
    const records = readFileSync(trace, "utf8");
    if (!records.includes('"type":"system"') || !records.includes('"type":"order"')) {
      throw new Error("未采集到 Pi 实际请求里的系统提示和顺序");
    }
    process.stdout.write(records);
    const question = Number(process.env.CTN_QUESTION);
    if (process.env.CTN_ROOT && Number.isSafeInteger(question) && question >= 1) {
      const view = questionDir(ctnRoot(), question);
      mkdirSync(view, { recursive: true });
      writeFileSync(join(view, "log.jsonl"), records.endsWith("\n") ? records : records + "\n");
    }
    console.log(JSON.stringify({ type: "answer", text: answer }));
  } finally {
    if (dirname(scratch) === temporaryRoot) {
      try {
        rmSync(scratch, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
      } catch (error) {
        // A locked directory must not replace the answer or the original Pi error.
        console.warn("Pi 临时目录清理失败（" + error.code + "），已保留：" + scratch);
      }
    }
  }
}

// Pi loads this module as an extension inside the single-question process.
export default function observePi(pi) {
  if (globalThis[Symbol.for("ctn.branch")]) return observe(pi);
  const trace = process.env.CTN_PI_TRACE;
  if (!trace) return;
  const reported = new Set();
  const emit = (record) => appendFileSync(trace, JSON.stringify(record) + "\n", "utf8");

  pi.on("before_provider_request", (event) => {
    const { messages, tools, system } = event.payload ?? {};
    if (!Array.isArray(messages)) return;
    const prompts = [textOf(system)];
    const toolNames = new Map();
    const order = [];
    const recordToolResult = (callId, name, content) => {
      const plugin = String(name || toolNames.get(callId) || "pi-tool");
      const text = textOf(content);
      if (!text) return;
      const id = "pi-" + createHash("sha256").update(JSON.stringify([callId, plugin, text])).digest("hex").slice(0, 16);
      if (!reported.has(id)) {
        emit({ type: "context", id, plugin, text });
        reported.add(id);
      }
      order.push(id);
    };
    for (const message of messages) {
      if (message.role === "system" || message.role === "developer") prompts.push(textOf(message.content));
      for (const call of message.tool_calls ?? []) toolNames.set(call.id, call.function?.name);
      for (const part of Array.isArray(message.content) ? message.content : []) {
        if (part.type === "tool_use") toolNames.set(part.id, part.name);
        if (part.type === "tool_result") recordToolResult(part.tool_use_id, part.name, part.content);
      }
      if (message.role === "tool") recordToolResult(message.tool_call_id, message.name, message.content);
    }
    const systemPrompt = prompts.filter(Boolean).join("\n\n");
    if (systemPrompt) emit({ type: "system", plugin: "pi-system", text: systemPrompt });
    const declarations = Array.isArray(tools) ? tools.map((tool) => tool.function?.name ?? tool.name).filter(Boolean) : [];
    emit({ type: "order", contextOrder: order.join(","), promptOrder: declarations.join(",") });
  });

  pi.on("message_end", ({ message }) => {
    if (message?.role !== "assistant") return;
    const text = textOf(message.content);
    if (!text) return;
    const outputTokens = message.usage?.output;
    emit({ type: "model", plugin: "pi", text, outputTokens: Number.isFinite(outputTokens) ? outputTokens : null });
  });
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => typeof part === "string" ? part : part.text ?? "").filter(Boolean).join("\n");
}
