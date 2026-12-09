import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import * as anthropic from "../model_API/model_interface/anthropic.ts";
import * as gemini from "../model_API/model_interface/gemini.ts";
import * as openaiChat from "../model_API/model_interface/openai_chat.ts";
import * as openaiResponse from "../model_API/model_interface/openai_response.ts";

export const modelRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
export const providerRoot = join(modelRoot, "model_provider");

const unset = "UNSET";
const paramOverrideKeys = [
  "max_tokens",
  "temperature",
  "top_p",
  "thinking_enable",
  "reasoning_effort",
  "parallel_tool_calls",
  "tools",
  "tool_choice",
  "voice",
];

export interface ModelInterface {
  callApi: (payload: Record<string, unknown>) => Promise<unknown>;
  parseStreamParts?: (chunk: unknown) => Array<Record<string, unknown>>;
  parseStreamChunk: (chunk: unknown) => string;
  parseResponse: (result: unknown) => string | null;
  parseResponseTurn: (result: unknown) => Record<string, unknown> | null;
}

const interfaces: Record<string, ModelInterface> = {
  openai_chat: openaiChat,
  openai_response: openaiResponse,
  anthropic,
  gemini,
};

function isUnset(value: unknown): boolean {
  return value === null || value === undefined || value === unset;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function cardPath(card: string): string {
  if (card.toLowerCase().endsWith(".json")) {
    return card;
  }
  const name = card.replace(/\.json$/i, "");
  return join(providerRoot, name, `${name}.json`);
}

export function loadCard(card: string | Record<string, unknown>): Record<string, unknown> {
  if (isRecord(card)) {
    return card;
  }
  const path = cardPath(card);
  const loaded: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isRecord(loaded)) {
    throw new Error(`model card must be a mapping: ${card}`);
  }
  return loaded;
}

export function loadInterface(card: string | Record<string, unknown>): ModelInterface {
  const cfg = isRecord(card) ? card : loadCard(card);
  const interfaceName = cfg.interface;
  if (isUnset(interfaceName) || interfaceName === "") {
    throw new Error("model card is missing interface");
  }
  const leaf = interfaces[String(interfaceName)];
  if (leaf === undefined) {
    throw new Error(`unknown model interface: ${String(interfaceName)}`);
  }
  return leaf;
}

function cleanOptionalString(value: unknown): string | null {
  if (isUnset(value) || value === "") {
    return null;
  }
  return String(value);
}

function mapping(value: unknown): Record<string, unknown> {
  return isRecord(value) ? { ...value } : {};
}

function asList(value: unknown): unknown[] {
  if (value === null || value === undefined) {
    return [];
  }
  return Array.isArray(value) ? [...value] : [value];
}

function envValue(name: unknown): string | null {
  if (isUnset(name) || name === "") {
    return null;
  }
  const value = process.env[String(name)];
  return value && value.length > 0 ? value : null;
}

function resolveApiKey(card: Record<string, unknown>, apiKey: unknown): string {
  if (!isUnset(apiKey) && apiKey !== "") {
    return String(apiKey);
  }
  const envName = card.api_key_env;
  if (isUnset(envName) || envName === "") {
    throw new Error("model card is missing api_key_env");
  }
  const value = process.env[String(envName)];
  if (!value) {
    throw new Error(`missing API key in environment variable ${String(envName)}`);
  }
  return value;
}

export interface CallOptions {
  messages?: unknown;
  context?: unknown;
  inputItems?: unknown;
  contents?: unknown;
  apiKey?: string | null;
  organization?: string | null;
  overrides?: Record<string, unknown>;
}

export function buildPayload(card: Record<string, unknown>, options: CallOptions = {}): Record<string, unknown> {
  const overrides = { ...(options.overrides ?? {}) };
  let parameters = mapping(card.parameters);
  const extraParameters = overrides.parameters;
  delete overrides.parameters;
  if (isRecord(extraParameters)) {
    parameters = { ...parameters, ...extraParameters };
  }
  for (const key of paramOverrideKeys) {
    if (key in overrides) {
      parameters[key] = overrides[key];
      delete overrides[key];
    }
  }
  const messages = options.messages === undefined ? card.messages : options.messages;
  const combined = [...asList(options.context), ...asList(messages)];
  const stream = "stream" in overrides ? overrides.stream : card.stream;
  delete overrides.stream;
  const model = "model" in overrides ? overrides.model : card.model;
  delete overrides.model;
  const baseUrl = "base_url" in overrides ? overrides.base_url : card.base_url;
  delete overrides.base_url;
  const interfaceName = "interface" in overrides ? overrides.interface : card.interface;
  delete overrides.interface;
  const clientKwargs = { ...mapping(card.client_kwargs), ...mapping(overrides.client_kwargs) };
  delete overrides.client_kwargs;
  const generateKwargs = { ...mapping(card.generate_kwargs), ...mapping(overrides.generate_kwargs) };
  delete overrides.generate_kwargs;
  const extraBody = { ...mapping(card.extra_body), ...mapping(overrides.extra_body) };
  delete overrides.extra_body;
  const organization = options.organization === undefined ? envValue(card.organization_env) : options.organization;
  const payload: Record<string, unknown> = {
    interface: interfaceName,
    api_key: resolveApiKey(card, options.apiKey),
    organization,
    base_url: cleanOptionalString(baseUrl),
    model,
    messages: combined,
    stream: stream === true,
    parameters,
    client_kwargs: clientKwargs,
    generate_kwargs: generateKwargs,
    extra_body: extraBody,
  };
  if (options.inputItems !== undefined) {
    payload.input_items = options.inputItems;
  }
  if (options.contents !== undefined) {
    payload.contents = options.contents;
  }
  const maxTokens = parameters.max_tokens;
  if (!isUnset(maxTokens)) {
    payload.max_tokens = maxTokens;
  }
  return { ...payload, ...overrides };
}

export async function callModel(
  card: string | Record<string, unknown> = "openai_chat_model",
  options: CallOptions = {},
): Promise<unknown> {
  const cfg = isRecord(card) ? card : loadCard(card);
  const payload = buildPayload(cfg, options);
  return loadInterface({ ...cfg, interface: payload.interface }).callApi(payload);
}
