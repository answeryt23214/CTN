import OpenAI from "openai";

import { withRecovery } from "../model_paramaters/context_limits/context_limits.ts";
import { readUsage, usagePart } from "../../model_runtime/usage.ts";
import { vendorRole } from "./roles.ts";

type RecordValue = Record<string, unknown>;

function omit(value: unknown): boolean {
  return value === null || value === undefined || value === "UNSET";
}

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function part(value: unknown): unknown {
  if (typeof value === "string" || isRecord(value)) {
    return value;
  }
  return value;
}

function contentOf(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => part(item));
  }
  return part(value);
}

export function formatMessages(messages: unknown): RecordValue[] {
  if (messages === null || messages === undefined) {
    return [];
  }
  if (typeof messages === "string") {
    return [{ role: "user", content: messages }];
  }
  const list = isRecord(messages) ? [messages] : Array.isArray(messages) ? messages : [];
  const result: RecordValue[] = [];
  let pending: unknown[] = [];
  const flush = (): void => {
    if (pending.length === 0) {
      return;
    }
    result.push({ role: "user", content: pending.map((item) => part(item)) });
    pending = [];
  };
  for (const item of list) {
    if (isRecord(item) && "role" in item) {
      flush();
      const message = { ...item, role: vendorRole(item.role) };
      if ("content" in message) {
        const converted = contentOf(message.content);
        message.content = converted === null || converted === undefined ? "" : converted;
      }
      result.push(promoteToolCalls(message));
      continue;
    }
    const converted = part(item);
    if (isRecord(converted) && converted.role === "tool") {
      flush();
      result.push(converted);
      continue;
    }
    pending.push(item);
  }
  flush();
  return result;
}

function field(raw: unknown, name: string): unknown {
  if (!isRecord(raw) && (raw === null || typeof raw !== "object")) {
    return undefined;
  }
  return (raw as RecordValue)[name];
}

export function parseResponse(result: unknown): string | null {
  const choices = field(result, "choices");
  if (Array.isArray(choices) && choices.length > 0) {
    const message = field(choices[0], "message");
    const content = field(message, "content");
    if (content) {
      return String(content);
    }
  }
  return null;
}

export function parseResponseTurn(result: unknown): RecordValue | null {
  const choices = field(result, "choices");
  if (!Array.isArray(choices) || choices.length === 0) {
    return null;
  }
  const choice = choices[0];
  const message = field(choice, "message");
  if (message === undefined) {
    return null;
  }
  const blocks: RecordValue[] = [];
  const reasoning = field(message, "reasoning_content");
  if (reasoning) {
    blocks.push({ type: "reasoning", text: String(reasoning) });
  }
  const content = field(message, "content");
  if (content) {
    blocks.push({ type: "text", text: String(content) });
  }
  const calls = field(message, "tool_calls");
  for (const call of Array.isArray(calls) ? calls : []) {
    const functionValue = field(call, "function");
    if (functionValue === undefined) {
      continue;
    }
    blocks.push({
      type: "tool-call",
      id: String(field(call, "id") ?? ""),
      name: String(field(functionValue, "name") ?? ""),
      arguments: field(functionValue, "arguments") ?? "",
    });
  }
  const payload: RecordValue = {
    type: "model_turn",
    blocks,
    finish_reason: String(field(choice, "finish_reason") ?? "stop"),
  };
  const usage = readUsage(field(result, "usage"));
  if (usage) {
    payload.usage = usage;
  }
  return payload;
}

export function parseStreamChunk(chunk: unknown): string {
  const choices = field(chunk, "choices");
  if (!Array.isArray(choices) || choices.length === 0) {
    return "";
  }
  const content = field(field(choices[0], "delta"), "content");
  return content ? String(content) : "";
}

export function parseStreamParts(chunk: unknown): RecordValue[] {
  const parts: RecordValue[] = [];
  const choices = field(chunk, "choices");
  for (const choice of Array.isArray(choices) ? choices : []) {
    const delta = field(choice, "delta");
    const content = field(delta, "content");
    if (content) {
      parts.push({ type: "text-delta", text: String(content) });
    }
    const reasoning = field(delta, "reasoning_content");
    if (reasoning) {
      parts.push({ type: "reasoning-delta", text: String(reasoning) });
    }
    const calls = field(delta, "tool_calls");
    for (const call of Array.isArray(calls) ? calls : []) {
      const functionValue = field(call, "function");
      if (functionValue === undefined) {
        continue;
      }
      parts.push({
        type: "tool-call-delta",
        index: Number(field(call, "index") ?? 0),
        id: field(call, "id") ?? null,
        name: field(functionValue, "name") ?? null,
        arguments: String(field(functionValue, "arguments") ?? ""),
      });
    }
    const finish = field(choice, "finish_reason");
    if (finish) {
      parts.push({ type: "finish", reason: String(finish) });
    }
  }
  const usage = usagePart(readUsage(field(chunk, "usage")));
  if (usage !== null) {
    parts.push(usage);
  }
  return parts;
}

function promoteToolCalls(message: RecordValue): RecordValue {
  let content = message.content;
  if (Array.isArray(content) && message.role === "assistant") {
    const thoughts = content
      .filter((item) => isRecord(item) && (item.type === "reasoning" || item.type === "thinking"))
      .map((item) => String((item as RecordValue).text ?? (item as RecordValue).thinking ?? ""));
    if (thoughts.length > 0 && !message.reasoning_content) {
      message.reasoning_content = thoughts.join("");
    }
    content = content.filter((item) => !(isRecord(item) && (item.type === "reasoning" || item.type === "thinking")));
    message.content = content;
  }
  if (!Array.isArray(content) || message.role !== "assistant") {
    return message;
  }
  const calls = content.filter((item) => isRecord(item) && item.type === "tool-call");
  if (calls.length === 0) {
    return message;
  }
  const texts = content
    .filter((item) => isRecord(item) && item.type === "text" && item.text)
    .map((item) => String((item as RecordValue).text ?? ""));
  message.content = texts.join("\n");
  message.tool_calls = calls.map((item) => {
    const call = item as RecordValue;
    return {
      id: String(call.id ?? ""),
      type: "function",
      function: {
        name: String(call.name ?? ""),
        arguments: argumentText(call.arguments),
      },
    };
  });
  return message;
}

function argumentText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  return JSON.stringify(value ?? {});
}

function functionTools(value: unknown): RecordValue[] {
  if (value === null || value === undefined || value === "UNSET") {
    return [];
  }
  const raw = Array.isArray(value) ? value : [value];
  const normalized: RecordValue[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      continue;
    }
    if (item.type === "function" && isRecord(item.function)) {
      normalized.push(item);
      continue;
    }
    if (!item.name) {
      continue;
    }
    normalized.push({
      type: "function",
      function: {
        name: String(item.name),
        description: String(item.description ?? ""),
        parameters: item.parameters ?? { type: "object", properties: {} },
      },
    });
  }
  return normalized;
}

function requestKwargs(
  parameters: RecordValue | null,
  stream: boolean,
  generateKwargs: RecordValue | null,
  extraBody: RecordValue | null,
): RecordValue {
  const params = parameters ?? {};
  const kwargs: RecordValue = {};
  if (!omit(params.temperature)) {
    kwargs.temperature = params.temperature;
  }
  if (!omit(params.top_p)) {
    kwargs.top_p = params.top_p;
  }
  if (!omit(params.max_tokens)) {
    kwargs.max_completion_tokens = params.max_tokens;
  }
  if (params.thinking_enable === false) {
    kwargs.thinking = { type: "disabled" };
  }
  if (params.thinking_enable === true && !omit(params.reasoning_effort)) {
    kwargs.reasoning_effort = params.reasoning_effort;
  }
  if (params.parallel_tool_calls === false) {
    kwargs.parallel_tool_calls = false;
  }
  const tools = functionTools(params.tools);
  if (tools.length > 0) {
    kwargs.tools = tools;
    if (!omit(params.tool_choice)) {
      kwargs.tool_choice = params.tool_choice;
    }
  }
  if (stream) {
    kwargs.stream_options = { include_usage: true };
  }
  if (!omit(params.voice)) {
    kwargs.modalities = ["text", "audio"];
    kwargs.audio = { voice: params.voice, format: "pcm16" };
  }
  if (generateKwargs) {
    Object.assign(kwargs, generateKwargs);
  }
  if (extraBody) {
    kwargs.extra_body = { ...extraBody, ...(isRecord(kwargs.extra_body) ? kwargs.extra_body : {}) };
  }
  return kwargs;
}

export async function callApi(payload: RecordValue): Promise<unknown> {
  return withRecovery(payload, async (request) => {
    const stream = request.stream === true;
    const clientArgs: ConstructorParameters<typeof OpenAI>[0] = {
      apiKey: String(request.api_key ?? ""),
    };
    if (typeof request.organization === "string" && request.organization.length > 0) {
      clientArgs.organization = request.organization;
    }
    if (typeof request.base_url === "string" && request.base_url.length > 0) {
      clientArgs.baseURL = request.base_url;
    }
    if (isRecord(request.client_kwargs)) {
      Object.assign(clientArgs, request.client_kwargs);
    }
    const requestArgs = {
      model: String(request.model ?? ""),
      messages: formatMessages(request.messages ?? []),
      stream,
      ...requestKwargs(
        isRecord(request.parameters) ? request.parameters : null,
        stream,
        isRecord(request.generate_kwargs) ? request.generate_kwargs : null,
        isRecord(request.extra_body) ? request.extra_body : null,
      ),
    };
    const client = new OpenAI(clientArgs);
    return client.chat.completions.create(requestArgs as never);
  });
}
