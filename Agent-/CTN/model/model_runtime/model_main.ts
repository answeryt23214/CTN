import { BlockAssembler } from "./assembler.ts";
import { callModel, loadCard, loadInterface, type ModelInterface } from "./call_model.ts";
import { textOf, turnFromPayload, turnToPayload } from "./blocks.ts";

type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function messageRequest(body: unknown): { messages: unknown[]; extras: RecordValue } {
  if (typeof body === "string") {
    return { messages: [{ role: "user", content: body }], extras: {} };
  }
  if (Array.isArray(body)) {
    return { messages: [...body], extras: {} };
  }
  if (isRecord(body) && Array.isArray(body.messages)) {
    const extras: RecordValue = {};
    if (body.tools !== undefined && body.tools !== null && !(Array.isArray(body.tools) && body.tools.length === 0) && body.tools !== "UNSET") {
      extras.tools = body.tools;
    }
    if (body.tool_choice !== undefined && body.tool_choice !== null && body.tool_choice !== "" && body.tool_choice !== "UNSET") {
      extras.tool_choice = body.tool_choice;
    }
    return { messages: [...body.messages], extras };
  }
  throw new Error("prompt content must be text or messages");
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return value !== null && typeof value === "object" && Symbol.asyncIterator in value;
}

export async function collect(card: string | RecordValue, result: unknown): Promise<unknown> {
  const leaf = loadInterface(isRecord(card) ? card : loadCard(card));
  if (isAsyncIterable(result)) {
    if (leaf.parseStreamParts !== undefined) {
      const assembler = new BlockAssembler();
      for await (const chunk of result) {
        for (const part of leaf.parseStreamParts(chunk)) {
          assembler.push(part);
        }
      }
      return turnToPayload(assembler.finish());
    }
    const parts: string[] = [];
    for await (const chunk of result) {
      const piece = leaf.parseStreamChunk(chunk);
      if (piece) {
        parts.push(piece);
      }
    }
    return parts.join("");
  }
  const turn = leaf.parseResponseTurn(result);
  if (turn !== null) {
    return turn;
  }
  const text = leaf.parseResponse(result);
  return text ?? result;
}

export function turnText(result: unknown): string | null {
  const turn = turnFromPayload(result);
  if (turn === null) {
    return null;
  }
  return textOf(turn);
}

export async function loadNamedCardAsync(
  cardId: string,
  kind: string,
  body: unknown,
  callParams: RecordValue | null = null,
): Promise<unknown> {
  if (kind !== "message") {
    throw new Error(`This process cannot load ${kind}`);
  }
  const { messages, extras } = messageRequest(body);
  const forwarded = { ...(callParams ?? {}) };
  delete forwarded.permission;
  delete forwarded.capabilities;
  const apiKey = typeof forwarded.api_key === "string" ? forwarded.api_key : undefined;
  delete forwarded.api_key;
  const cfg = loadCard(cardId);
  const overrides = { ...forwarded, ...extras };
  const result = await callModel(cfg, {
    messages,
    apiKey,
    overrides,
  });
  const interfaceName = overrides.interface;
  const effective = typeof interfaceName === "string" && interfaceName.length > 0
    ? { ...cfg, interface: interfaceName }
    : cfg;
  return collect(effective, result);
}

export async function emitText(leaf: ModelInterface, result: unknown): Promise<string> {
  const collected = isAsyncIterable(result) ? await collectResult(leaf, result) : result;
  const text = turnText(collected);
  if (text !== null) {
    return text;
  }
  const parsed = leaf.parseResponse(collected);
  return parsed ?? String(collected ?? "");
}

async function collectResult(leaf: ModelInterface, result: AsyncIterable<unknown>): Promise<unknown> {
  if (leaf.parseStreamParts !== undefined) {
    const assembler = new BlockAssembler();
    for await (const chunk of result) {
      for (const part of leaf.parseStreamParts(chunk)) {
        assembler.push(part);
      }
    }
    return turnToPayload(assembler.finish());
  }
  const parts: string[] = [];
  for await (const chunk of result) {
    const piece = leaf.parseStreamChunk(chunk);
    if (piece) {
      parts.push(piece);
    }
  }
  return parts.join("");
}
