export interface TextBlock {
  type: "text";
  text: string;
}

export interface ReasoningBlock {
  type: "reasoning";
  text: string;
}

export interface ToolCallBlock {
  type: "tool-call";
  name: string;
  arguments: unknown;
  id: string;
  index: number;
}

export interface ToolResultBlock {
  type: "tool-result";
  request_id: string;
  output: unknown;
  is_error: boolean;
}

export type Block = TextBlock | ReasoningBlock | ToolCallBlock | ToolResultBlock;

export interface ModelTurn {
  blocks: Block[];
  finish_reason: string;
  usage: Record<string, unknown> | null;
}

export function textOf(turn: ModelTurn): string {
  return turn.blocks
    .filter((block): block is TextBlock => block.type === "text" && block.text.length > 0)
    .map((block) => block.text)
    .join("\n");
}

export function toolCallsOf(turn: ModelTurn): ToolCallBlock[] {
  return turn.blocks.filter((block): block is ToolCallBlock => block.type === "tool-call");
}

export function turnToPayload(turn: ModelTurn): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    type: "model_turn",
    blocks: turn.blocks.map((block) => ({ ...block })),
    finish_reason: turn.finish_reason,
  };
  if (turn.usage !== null) {
    payload.usage = { ...turn.usage };
  }
  return payload;
}

export function blockFromPayload(raw: unknown): Block | null {
  if (raw === null || typeof raw !== "object") {
    return null;
  }
  const record = raw as Record<string, unknown>;
  if (record.type === "text") {
    return { type: "text", text: String(record.text ?? "") };
  }
  if (record.type === "reasoning") {
    return { type: "reasoning", text: String(record.text ?? "") };
  }
  if (record.type === "tool-call") {
    return {
      type: "tool-call",
      name: String(record.name ?? ""),
      arguments: record.arguments,
      id: String(record.id ?? ""),
      index: Number(record.index ?? 0),
    };
  }
  if (record.type === "tool-result") {
    return {
      type: "tool-result",
      request_id: String(record.request_id ?? ""),
      output: record.output,
      is_error: Boolean(record.is_error),
    };
  }
  return null;
}

export function turnFromPayload(raw: unknown): ModelTurn | null {
  if (raw === null || typeof raw !== "object") {
    return null;
  }
  const record = raw as Record<string, unknown>;
  if (record.type !== "model_turn") {
    return null;
  }
  const blocks = Array.isArray(record.blocks)
    ? record.blocks.map((item) => blockFromPayload(item)).filter((block): block is Block => block !== null)
    : [];
  const usage = record.usage;
  return {
    blocks,
    finish_reason: String(record.finish_reason ?? "stop"),
    usage: usage !== null && typeof usage === "object" ? { ...(usage as Record<string, unknown>) } : null,
  };
}
