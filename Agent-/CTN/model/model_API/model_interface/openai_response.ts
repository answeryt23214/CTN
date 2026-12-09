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
    return { type: "input_text", text: field(value, "text") ?? "" };
  }
  if (kind === "thinking") {
    return { type: "input_text", text: field(value, "thinking") ?? "" };
  }
  if (kind === "tool_call") {
    return { type: "function_call", call_id: field(value, "id") ?? "", name: field(value, "name") ?? "", arguments: field(value, "input") ?? "" };
  }
  if (kind === "tool_result") {
    return { type: "function_call_output", call_id: field(value, "id") ?? "", output: field(value, "output") ?? "" };
  }
  return value;
}

function contentOf(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => part(item));
  }
  return part(value);
}

function responseItems(item: RecordValue): RecordValue[] {
  if ((item.type === "function_call" || item.type === "function_call_output") && !("role" in item)) {
    return [{ ...item }];
  }
  if (item.role === "tool") {
    const output = typeof item.content === "string" ? item.content : JSON.stringify(item.content);
    return [{ type: "function_call_output", call_id: String(item.tool_call_id ?? ""), output }];
  }
  const content = item.content;
  const role = item.role ? vendorRole(item.role) : "";
  if (role === "assistant" && Array.isArray(content)) {
    const items: RecordValue[] = [];
    const texts: string[] = [];
    for (const block of content) {
      if (isRecord(block) && block.type === "tool-call") {
        const argumentsValue = typeof block.arguments === "string" ? block.arguments : JSON.stringify(block.arguments ?? {});
        items.push({ type: "function_call", call_id: String(block.id ?? ""), name: String(block.name ?? ""), arguments: argumentsValue });
      } else if (isRecord(block) && block.type === "text" && block.text) {
        texts.push(String(block.text));
      }
    }
    if (texts.length > 0) {
      items.unshift({ role: "assistant", content: texts.join("\n") });
    }
    return items.length > 0 ? items : [{ role: "assistant", content: contentOf(content) }];
  }
  const copied = { ...item };
  if (item.role) {
    copied.role = role;
  }
  if ("content" in copied) {
    copied.content = contentOf(copied.content);
  }
  return [copied];
}

export function formatMessages(messages: unknown): unknown[] {
  if (messages === null || messages === undefined) {
    return [];
  }
  if (typeof messages === "string") {
    return [{ role: "user", content: messages }];
  }
  const list = isRecord(messages) ? [messages] : Array.isArray(messages) ? messages : [];
  const result: unknown[] = [];
  let pending: unknown[] = [];
  const flush = (): void => {
    if (pending.length === 0) {
      return;
    }
    result.push({ role: "user", content: pending.map((item) => part(item)) });
    pending = [];
  };
  for (const item of list) {
    if (isRecord(item) && ("role" in item || item.type === "function_call" || item.type === "function_call_output")) {
      flush();
      result.push(...responseItems(item));
      continue;
    }
    const converted = part(item);
    if (isRecord(converted) && (converted.type === "function_call" || converted.type === "function_call_output")) {
      flush();
      result.push(converted);
      continue;
    }
    pending.push(item);
  }
  flush();
  return result;
}

export function parseResponse(result: unknown): string | null {
  const outputText = field(result, "output_text");
  return outputText ? String(outputText) : null;
}

export function parseResponseTurn(result: unknown): RecordValue | null {
  const blocks: RecordValue[] = [];
  const outputText = field(result, "output_text");
  if (outputText) {
    blocks.push({ type: "text", text: String(outputText) });
  }
  const output = field(result, "output");
  for (const item of Array.isArray(output) ? output : []) {
    if (field(item, "type") !== "function_call") {
      continue;
    }
    blocks.push({
      type: "tool-call",
      id: String(field(item, "call_id") ?? field(item, "id") ?? ""),
      name: String(field(item, "name") ?? ""),
      arguments: field(item, "arguments") ?? "",
    });
  }
  const payload: RecordValue = { type: "model_turn", blocks, finish_reason: "stop" };
  const usage = readUsage(field(result, "usage"));
  if (usage) {
    payload.usage = usage;
  }
  return payload;
}

export function parseStreamChunk(chunk: unknown): string {
  const delta = field(chunk, "delta");
  if (typeof delta === "string" && delta.length > 0) {
    return delta;
  }
  const text = field(delta, "text");
  return text ? String(text) : "";
}

export function absorbText(seen: string, piece: string): [string, boolean] {
  if (piece && seen && piece === seen) {
    return [seen, false];
  }
  return [seen + piece, true];
}

export async function* dropRepeatedText(stream: AsyncIterable<unknown>): AsyncGenerator<unknown> {
  let seen = "";
  for await (const chunk of stream) {
    if (field(chunk, "type") !== "response.output_text.delta") {
      yield chunk;
      continue;
    }
    const piece = String(field(chunk, "delta") ?? field(chunk, "text") ?? "");
    const [next, keep] = absorbText(seen, piece);
    seen = next;
    if (keep) {
      yield chunk;
    }
  }
}

export function parseStreamParts(chunk: unknown): RecordValue[] {
  const kind = field(chunk, "type");
  if (kind === "response.output_text.delta") {
    const text = field(chunk, "delta") ?? field(chunk, "text");
    return text ? [{ type: "text-delta", text: String(text) }] : [];
  }
  if (kind === "response.output_text.done") {
    return [];
  }
  if (kind === "response.function_call_arguments.delta") {
    return [{
      type: "tool-call-delta",
      index: 0,
      name: field(chunk, "name") ?? null,
      arguments: String(field(chunk, "delta") ?? ""),
    }];
  }
  if (kind === "response.completed") {
    const parts: RecordValue[] = [{ type: "finish", reason: "stop" }];
    const response = field(chunk, "response");
    const part = usagePart(readUsage(field(response, "usage"))) ?? usagePart(readUsage(field(chunk, "usage")));
    if (part !== null) {
      parts.push(part);
    }
    return parts;
  }
  return [];
}

function requestKwargs(parameters: RecordValue | null, stream: boolean, generateKwargs: RecordValue | null, extraBody: RecordValue | null): RecordValue {
  const params = parameters ?? {};
  const kwargs: RecordValue = {};
  if (!omit(params.temperature)) kwargs.temperature = params.temperature;
  if (!omit(params.top_p)) kwargs.top_p = params.top_p;
  if (!omit(params.max_tokens)) kwargs.max_output_tokens = params.max_tokens;
  if (params.thinking_enable === true && !omit(params.reasoning_effort)) kwargs.reasoning_effort = params.reasoning_effort;
  if (params.parallel_tool_calls === false) kwargs.parallel_tool_calls = false;
  if (!omit(params.tools)) kwargs.tools = params.tools;
  if (!omit(params.tool_choice)) kwargs.tool_choice = params.tool_choice;
  if (stream) kwargs.stream_options = { include_usage: true };
  if (generateKwargs) Object.assign(kwargs, generateKwargs);
  if (extraBody) kwargs.extra_body = { ...extraBody, ...(isRecord(kwargs.extra_body) ? kwargs.extra_body : {}) };
  return kwargs;
}

export async function callApi(payload: RecordValue): Promise<unknown> {
  return withRecovery(payload, async (request) => {
    const stream = request.stream === true;
    const clientArgs: ConstructorParameters<typeof OpenAI>[0] = { apiKey: String(request.api_key ?? "") };
    if (typeof request.organization === "string" && request.organization.length > 0) clientArgs.organization = request.organization;
    if (typeof request.base_url === "string" && request.base_url.length > 0) clientArgs.baseURL = request.base_url;
    if (isRecord(request.client_kwargs)) Object.assign(clientArgs, request.client_kwargs);
    const items = request.input_items ?? formatMessages(request.messages ?? []);
    const requestArgs = {
      model: String(request.model ?? ""),
      input: items,
      stream,
      ...requestKwargs(
        isRecord(request.parameters) ? request.parameters : null,
        stream,
        isRecord(request.generate_kwargs) ? request.generate_kwargs : null,
        isRecord(request.extra_body) ? request.extra_body : null,
      ),
    };
    const client = new OpenAI(clientArgs);
    const result = await client.responses.create(requestArgs as never);
    if (stream && result !== null && typeof result === "object" && Symbol.asyncIterator in result) {
      return dropRepeatedText(result as AsyncIterable<unknown>);
    }
    return result;
  });
}
