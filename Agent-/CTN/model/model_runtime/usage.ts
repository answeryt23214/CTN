/** Provider usage numbers, normalized to input and output tokens. */

const inputNames = ["input", "input_tokens", "prompt_tokens", "prompt_token_count", "promptTokenCount"];
const outputNames = ["output", "output_tokens", "completion_tokens", "candidates_token_count", "candidatesTokenCount"];

export function readUsage(raw: unknown): Record<string, number> | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const found: Record<string, number> = {};
  const incoming = pick(raw, inputNames);
  const outgoing = pick(raw, outputNames);
  if (incoming !== null) {
    found.input = incoming;
  }
  if (outgoing !== null) {
    found.output = outgoing;
  }
  return Object.keys(found).length === 0 ? null : found;
}

function pick(raw: unknown, names: string[]): number | null {
  if (raw === null || typeof raw !== "object") {
    return null;
  }
  const record = raw as Record<string, unknown>;
  for (const name of names) {
    const value = record[name];
    if (typeof value === "number" && Number.isInteger(value)) {
      return value;
    }
  }
  return null;
}

export function usagePart(usage: Record<string, number> | null): Record<string, unknown> | null {
  if (usage === null || Object.keys(usage).length === 0) {
    return null;
  }
  return { type: "usage", usage: { ...usage } };
}
