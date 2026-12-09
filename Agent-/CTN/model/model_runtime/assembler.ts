import { type ModelTurn, type ReasoningBlock, type TextBlock, type ToolCallBlock } from "./blocks.ts";

interface ToolSlot {
  id: string;
  name: string;
  arguments: unknown;
}

export class BlockAssembler {
  private text: string[] = [];
  private reasoning: string[] = [];
  private tools = new Map<number, ToolSlot>();
  private finishReason = "stop";
  private usage: Record<string, unknown> | null = null;
  private errors: string[] = [];

  push(part: unknown): void {
    if (part === null || typeof part !== "object") {
      if (part) {
        this.text.push(String(part));
      }
      return;
    }
    const record = part as Record<string, unknown>;
    const kind = record.type;
    if (kind === "text" || kind === "text-delta") {
      if (record.text) {
        this.text.push(String(record.text));
      }
      return;
    }
    if (kind === "reasoning" || kind === "reasoning-delta") {
      if (record.text) {
        this.reasoning.push(String(record.text));
      }
      return;
    }
    if (kind === "tool-call" || kind === "tool-call-delta") {
      const index = Number(record.index ?? 0);
      const slot = this.tools.get(index) ?? {
        id: "",
        name: "",
        arguments: kind === "tool-call-delta" ? "" : null,
      };
      this.tools.set(index, slot);
      if (record.id) {
        slot.id = String(record.id);
      }
      if (record.name) {
        slot.name = String(record.name);
      }
      if (kind === "tool-call") {
        slot.arguments = record.arguments;
      } else if (record.arguments) {
        const previous = typeof slot.arguments === "string" ? slot.arguments : "";
        slot.arguments = previous + String(record.arguments);
      }
      return;
    }
    if (kind === "finish") {
      this.finishReason = String(record.reason ?? "stop");
      return;
    }
    if (kind === "usage" && record.usage !== null && typeof record.usage === "object") {
      this.usage = { ...(this.usage ?? {}), ...(record.usage as Record<string, unknown>) };
    }
  }

  finish(): ModelTurn {
    const blocks: ModelTurn["blocks"] = [];
    if (this.text.length > 0) {
      const text: TextBlock = { type: "text", text: this.text.join("") };
      blocks.push(text);
    }
    if (this.reasoning.length > 0) {
      const reasoning: ReasoningBlock = { type: "reasoning", text: this.reasoning.join("") };
      blocks.push(reasoning);
    }
    if (this.tools.size > 0 && this.finishReason !== "max-tokens" && this.finishReason !== "length") {
      for (const index of [...this.tools.keys()].sort((left, right) => left - right)) {
        const slot = this.tools.get(index);
        if (slot === undefined) {
          continue;
        }
        if (slot.name.length === 0) {
          this.errors.push(`tool call ${index} has no name`);
          continue;
        }
        if (typeof slot.arguments === "string" && slot.arguments.length > 0) {
          try {
            JSON.parse(slot.arguments);
          } catch {
            this.errors.push(`tool call ${index} arguments are not JSON`);
          }
        }
        const call: ToolCallBlock = {
          type: "tool-call",
          name: slot.name,
          arguments: slot.arguments,
          id: slot.id,
          index,
        };
        blocks.push(call);
      }
    }
    if (this.errors.length > 0) {
      blocks.push({ type: "text", text: this.errors.join("; ") });
    }
    return { blocks, finish_reason: this.finishReason, usage: this.usage };
  }
}

export function assemble(parts: unknown[]): ModelTurn {
  const assembler = new BlockAssembler();
  for (const part of parts) {
    assembler.push(part);
  }
  return assembler.finish();
}
