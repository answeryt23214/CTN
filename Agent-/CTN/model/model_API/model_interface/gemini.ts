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

function geminiRole(role: unknown): string {
  const vendor = vendorRole(role);
  return vendor === "assistant" || vendor === "model" ? "model" : "user";
}

function partsOf(content: unknown): RecordValue[] {
  if (content === null || content === undefined) {
    return [];
  }
  if (typeof content === "string") {
    return [{ text: content }];
  }
  const list = Array.isArray(content) ? content : [content];
  const parts: RecordValue[] = [];
  for (const part of list) {
    if (typeof part === "string") {
      parts.push({ text: part });
      continue;
    }
    if (isRecord(part)) {
      if (part.type === "tool-call") {
        let argumentsValue = part.arguments;
        if (typeof argumentsValue === "string") {
          try {
            argumentsValue = JSON.parse(argumentsValue);
          } catch {
            argumentsValue = { raw: argumentsValue };
          }
        }
        parts.push({
          function_call: {
            name: String(part.name ?? ""),
            args: isRecord(argumentsValue) ? argumentsValue : {},
          },
        });
        continue;
      }
      if ("text" in part || "inline_data" in part || "file_data" in part) {
        parts.push(part);
        continue;
      }
      if (part.type === "text") {
        parts.push({ text: part.text ?? "" });
        continue;
      }
    }
    const kind = field(part, "type");
    if (kind === "text") {
      parts.push({ text: String(field(part, "text") ?? "") });
    } else if (kind === "thinking") {
      parts.push({ text: String(field(part, "thinking") ?? "") });
    } else if (kind === "hint") {
      const hint = field(part, "hint") ?? "";
      parts.push({ text: Array.isArray(hint) ? hint.map((item) => String(item)).join(" ") : String(hint) });
    } else if (kind === "data") {
      const source = field(part, "source");
      const mediaType = String(field(source, "media_type") ?? "application/octet-stream");
      if (field(source, "type") === "url") {
        parts.push({ file_data: { file_uri: field(source, "url") ?? "" } });
      } else {
        parts.push({ inline_data: { mime_type: mediaType, data: field(source, "data") ?? "" } });
      }
    } else if (isRecord(part)) {
      parts.push(part);
    }
  }
  return parts;
}

function geminiMessageParts(item: RecordValue): RecordValue[] {
  if (item.role === "tool") {
    const output = item.content;
    return [{
      function_response: {
        name: String(item.name ?? ""),
        response: isRecord(output) ? output : { output },
      },
    }];
  }
  return partsOf(item.content);
}

export function formatMessages(messages: unknown): RecordValue[] {
  if (messages === null || messages === undefined) {
    return [];
  }
  if (typeof messages === "string") {
    return [{ role: "user", parts: [{ text: messages }] }];
  }
  const list = isRecord(messages) ? [messages] : Array.isArray(messages) ? messages : [];
  const result: RecordValue[] = [];
  let pending: unknown[] = [];
  const flush = (): void => {
    if (pending.length === 0) {
      return;
    }
    result.push({ role: "user", parts: partsOf(pending) });
    pending = [];
  };
  for (const item of list) {
    if (isRecord(item) && ("role" in item || "parts" in item)) {
      flush();
      if ("parts" in item) {
        result.push({ role: geminiRole(item.role ?? "user"), parts: item.parts ?? [] });
        continue;
      }
      result.push({ role: geminiRole(item.role ?? "user"), parts: geminiMessageParts(item) });
      continue;
    }
    pending.push(item);
  }
  flush();
  return result;
}

export function parseResponse(result: unknown): string | null {
  const text = field(result, "text");
  return typeof text === "string" && text.length > 0 ? text : null;
}

function functionCalls(result: unknown): RecordValue[] {
  const found: RecordValue[] = [];
  const candidates = field(result, "candidates");
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const content = field(candidate, "content");
    const parts = field(content, "parts");
    for (const part of Array.isArray(parts) ? parts : []) {
      const call = field(part, "function_call");
      if (call === undefined || call === null) {
        continue;
      }
      found.push({
        type: "tool-call",
        id: String(field(call, "id") ?? ""),
        name: String(field(call, "name") ?? ""),
        arguments: field(call, "args") ?? {},
      });
    }
  }
  return found;
}

export function parseResponseTurn(result: unknown): RecordValue | null {
  const text = parseResponse(result);
  const calls = functionCalls(result);
  const usage = readUsage(field(result, "usage_metadata"));
  if (text === null && usage === null && calls.length === 0) {
    return null;
  }
  const blocks: RecordValue[] = [];
  if (text) {
    blocks.push({ type: "text", text });
  }
  blocks.push(...calls);
  const payload: RecordValue = { type: "model_turn", blocks, finish_reason: "stop" };
  if (usage) {
    payload.usage = usage;
  }
  return payload;
}

export function parseStreamParts(chunk: unknown): RecordValue[] {
  const parts: RecordValue[] = [];
  const text = field(chunk, "text");
  if (typeof text === "string" && text.length > 0) {
    parts.push({ type: "text-delta", text });
  }
  const part = usagePart(readUsage(field(chunk, "usage_metadata")));
  if (part !== null) {
    parts.push(part);
  }
  return parts;
}

export function parseStreamChunk(chunk: unknown): string {
  const text = field(chunk, "text");
  return typeof text === "string" && text.length > 0 ? text : "";
}

function configOf(parameters: RecordValue | null, generateKwargs: RecordValue | null, extraBody: RecordValue | null): RecordValue {
  const params = parameters ?? {};
  const config: RecordValue = {};
  if (!omit(params.temperature)) {
    config.temperature = params.temperature;
  }
  if (!omit(params.top_p)) {
    config.top_p = params.top_p;
  }
  if (!omit(params.max_tokens)) {
    config.max_output_tokens = params.max_tokens;
  }
  if (!omit(params.tools)) {
    config.tools = params.tools;
  }
  if (!omit(params.tool_choice)) {
    config.tool_choice = params.tool_choice;
  }
  if (generateKwargs) {
    Object.assign(config, generateKwargs);
  }
  if (extraBody) {
    config.extra_body = { ...extraBody, ...(isRecord(config.extra_body) ? config.extra_body : {}) };
  }
  return config;
}

export async function callApi(payload: RecordValue): Promise<unknown> {
  return withRecovery(payload, async (request) => {
    const packageName = "@google/genai";
    const loaded = await import(packageName).catch(() => {
      throw new Error("需要安装 @google/genai");
    }) as { GoogleGenAI?: new (args: RecordValue) => { aio?: { models: { generateContent: Function; generateContentStream: Function } }; models?: { generateContent: Function; generateContentStream: Function } } };
    const Client = loaded.GoogleGenAI;
    if (Client === undefined) {
      throw new Error("需要安装 @google/genai");
    }
    const client = new Client({
      apiKey: request.api_key,
      ...(isRecord(request.client_kwargs) ? request.client_kwargs : {}),
    });
    const config = configOf(
      isRecord(request.parameters) ? request.parameters : null,
      isRecord(request.generate_kwargs) ? request.generate_kwargs : null,
      isRecord(request.extra_body) ? request.extra_body : null,
    );
    const raw = request.contents;
    const contents = formatMessages(raw !== undefined && raw !== null ? raw : request.messages ?? []);
    const models = client.models;
    if (models === undefined) {
      throw new Error("需要安装 @google/genai");
    }
    if (request.stream === true) {
      return models.generateContentStream({ model: request.model, contents, config });
    }
    return models.generateContent({ model: request.model, contents, config });
  });
}
