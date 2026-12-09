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

function field(raw: unknown, name: string): unknown {
  if (raw === null || typeof raw !== "object") {
    return undefined;
  }
  return (raw as RecordValue)[name];
}

function part(value: unknown): unknown {
  if (typeof value === "string" || isRecord(value)) {
    return value;
  }
  const kind = field(value, "type");
  if (kind === "text") {
    return { type: "text", text: field(value, "text") ?? "" };
  }
  if (kind === "thinking") {
    return { type: "thinking", thinking: field(value, "thinking") ?? "", ...(isRecord(field(value, "extra")) ? field(value, "extra") as RecordValue : {}) };
  }
  if (kind === "hint") {
    const hint = field(value, "hint") ?? "";
    return { type: "text", text: Array.isArray(hint) ? hint.map((item) => String(item)).join(" ") : String(hint) };
  }
  if (kind === "data") {
    const source = field(value, "source");
    const mediaType = String(field(source, "media_type") ?? "application/octet-stream");
    if (field(source, "type") === "url") {
      return { type: "image", source: { type: "url", url: field(source, "url") ?? "", media_type: mediaType } };
    }
    return { type: "image", source: { type: "base64", media_type: mediaType, data: field(source, "data") ?? "" } };
  }
  if (kind === "tool_call") {
    return { type: "tool_use", id: field(value, "id") ?? "", name: field(value, "name") ?? "", input: field(value, "input") ?? "" };
  }
  if (kind === "tool_result") {
    return { type: "tool_result", tool_use_id: field(value, "id") ?? "", content: field(value, "output") ?? "" };
  }
  return value;
}

function contentOf(value: unknown): unknown {
  if (typeof value === "string") {
    return value;
  }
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
      const role = vendorRole(item.role);
      if (role === "system") {
        result.push({ role: "user", content: contentOf(item.content) });
        continue;
      }
      const message: RecordValue = { role, content: contentOf(item.content ?? item) };
      if (item.tool_call_id) {
        message.tool_call_id = item.tool_call_id;
      }
      result.push(anthropicTools(message));
      continue;
    }
    pending.push(item);
  }
  flush();
  return result;
}

function anthropicTools(message: RecordValue): RecordValue {
  const content = message.content;
  if (message.role === "assistant" && Array.isArray(content)) {
    message.content = content.map((item) => {
      if (!isRecord(item)) {
        return item;
      }
      if (item.type === "tool-call") {
        let argumentsValue = item.arguments;
        if (typeof argumentsValue === "string") {
          try {
            argumentsValue = JSON.parse(argumentsValue);
          } catch {
            argumentsValue = { raw: argumentsValue };
          }
        }
        return {
          type: "tool_use",
          id: String(item.id ?? ""),
          name: String(item.name ?? ""),
          input: isRecord(argumentsValue) ? argumentsValue : {},
        };
      }
      if (item.type === "text") {
        return { type: "text", text: item.text ?? "" };
      }
      return item;
    });
    return message;
  }
  if (message.role === "tool") {
    const output = message.content;
    return {
      role: "user",
      content: [{
        type: "tool_result",
        tool_use_id: String(message.tool_call_id ?? ""),
        content: typeof output === "string" ? output : String(output),
      }],
    };
  }
  return message;
}

export function parseResponse(result: unknown): string | null {
  const content = field(result, "content");
  if (Array.isArray(content) && content.length > 0) {
    const joined = content.map((block) => String(field(block, "text") ?? "")).join("");
    return joined.length > 0 ? joined : null;
  }
  return null;
}

export function parseResponseTurn(result: unknown): RecordValue | null {
  const blocks: RecordValue[] = [];
  const content = field(result, "content");
  for (const block of Array.isArray(content) ? content : []) {
    const kind = field(block, "type");
    if (kind === "text") {
      const text = field(block, "text");
      if (text) {
        blocks.push({ type: "text", text: String(text) });
      }
    } else if (kind === "tool_use") {
      blocks.push({
        type: "tool-call",
        id: String(field(block, "id") ?? ""),
        name: String(field(block, "name") ?? ""),
        arguments: field(block, "input") ?? {},
      });
    }
  }
  const payload: RecordValue = {
    type: "model_turn",
    blocks,
    finish_reason: String(field(result, "stop_reason") ?? "stop"),
  };
  const usage = readUsage(field(result, "usage"));
  if (usage) {
    payload.usage = usage;
  }
  return payload;
}

export function parseStreamChunk(chunk: unknown): string {
  const delta = field(chunk, "delta");
  const text = field(delta, "text");
  return text ? String(text) : "";
}

export function parseStreamParts(chunk: unknown): RecordValue[] {
  const kind = field(chunk, "type");
  if (kind === "content_block_start") {
    const block = field(chunk, "content_block");
    if (field(block, "type") === "tool_use") {
      return [{
        type: "tool-call-delta",
        index: Number(field(chunk, "index") ?? 0),
        id: String(field(block, "id") ?? ""),
        name: String(field(block, "name") ?? ""),
        arguments: "",
      }];
    }
  }
  if (kind === "content_block_delta") {
    const delta = field(chunk, "delta");
    const deltaKind = field(delta, "type");
    if (deltaKind === "text_delta") {
      const text = field(delta, "text");
      return text ? [{ type: "text-delta", text: String(text) }] : [];
    }
    if (deltaKind === "input_json_delta") {
      return [{ type: "tool-call-delta", index: 0, arguments: String(field(delta, "partial_json") ?? "") }];
    }
  }
  if (kind === "message_start") {
    const part = usagePart(readUsage(field(field(chunk, "message"), "usage")));
    return part === null ? [] : [part];
  }
  if (kind === "message_delta") {
    const stop = field(field(chunk, "delta"), "stop_reason");
    const parts: RecordValue[] = [];
    if (stop) {
      parts.push({ type: "finish", reason: String(stop) });
    }
    const part = usagePart(readUsage(field(chunk, "usage")));
    if (part !== null) {
      parts.push(part);
    }
    return parts;
  }
  return [];
}

function requestKwargs(parameters: RecordValue | null, generateKwargs: RecordValue | null, extraBody: RecordValue | null): RecordValue {
  const params = parameters ?? {};
  const kwargs: RecordValue = {};
  if (!omit(params.temperature)) {
    kwargs.temperature = params.temperature;
  }
  if (!omit(params.top_p)) {
    kwargs.top_p = params.top_p;
  }
  if (!omit(params.tools)) {
    kwargs.tools = params.tools;
  }
  if (!omit(params.tool_choice)) {
    kwargs.tool_choice = params.tool_choice;
  }
  if (!omit(params.reasoning_effort)) {
    const effort = String(params.reasoning_effort);
    if (!["off", "low", "high", "max"].includes(effort)) {
      throw new Error("Anthropic reasoning_effort 只能是 off、low、high、max");
    }
    kwargs.thinking = { type: effort === "off" ? "disabled" : "enabled" };
    if (effort !== "off") {
      kwargs.output_config = { effort };
    }
  }
  if (generateKwargs) {
    Object.assign(kwargs, generateKwargs);
  }
  if (extraBody) {
    kwargs.extra_body = { ...extraBody, ...(isRecord(kwargs.extra_body) ? kwargs.extra_body : {}) };
  }
  return kwargs;
}

function sdkBaseUrl(root: string): string {
  const base = root.replace(/\/+$/u, "");
  const url = new URL(base);
  if (!url.pathname.endsWith("/v1")) {
    return base;
  }
  const pathname = url.pathname.slice(0, -"/v1".length).replace(/\/+$/u, "");
  return `${url.origin}${pathname}`;
}

function maxTokens(request: RecordValue): number {
  let current = request.max_tokens;
  const parameters = isRecord(request.parameters) ? request.parameters : {};
  if (omit(current)) {
    current = parameters.max_tokens;
  }
  if (omit(current)) {
    throw new Error("Anthropic requires max_tokens; set it on the model card");
  }
  return Number(current);
}

export async function callApi(payload: RecordValue): Promise<unknown> {
  return withRecovery(payload, async (request) => {
    const packageName = "@anthropic-ai/sdk";
    const loaded = await import(packageName).catch(() => {
      throw new Error("需要安装 @anthropic-ai/sdk");
    }) as { default?: new (args: RecordValue) => { messages: { create: (args: RecordValue) => Promise<unknown> } } };
    const AnthropicClient = loaded.default;
    if (AnthropicClient === undefined) {
      throw new Error("需要安装 @anthropic-ai/sdk");
    }
    const parameters = isRecord(request.parameters) ? request.parameters : {};
    const clientArgs: RecordValue = {
      apiKey: request.api_key,
      ...(typeof request.base_url === "string" && request.base_url.length > 0 ? { baseURL: sdkBaseUrl(request.base_url) } : {}),
      ...(isRecord(request.client_kwargs) ? request.client_kwargs : {}),
    };
    const requestArgs = {
      model: request.model,
      messages: formatMessages(request.messages ?? []),
      max_tokens: maxTokens(request),
      stream: request.stream === true,
      ...requestKwargs(parameters, isRecord(request.generate_kwargs) ? request.generate_kwargs : null, isRecord(request.extra_body) ? request.extra_body : null),
    };
    const client = new AnthropicClient(clientArgs);
    return client.messages.create(requestArgs);
  });
}
