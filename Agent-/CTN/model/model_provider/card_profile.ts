import { resolveDefaultContextLength } from "../model_API/model_paramaters/context_limits/context_limits.ts";

export const unset = "UNSET";

export interface ModelConfiguration {
  capability: string;
  card_id: string;
  provider: string;
  model: string;
  context_limit: number;
  call_params: Record<string, unknown>;
  api_key_env: string;
}

export function declarationFromCard(
  capabilityId: string,
  card: Record<string, unknown>,
  changes: Array<[string, string]>,
): ModelConfiguration {
  let provider = String(card.provider);
  let modelName = String(card.model);
  const parameters = { ...(isRecord(card.parameters) ? card.parameters : {}) };
  const callParams: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parameters)) {
    if (value !== unset) {
      callParams[key] = value;
    }
  }
  const known = new Set([...Object.keys(parameters), "model", "provider", "base_url", "stream", "permission", "capabilities"]);
  for (const [topic, raw] of changes) {
    if (!known.has(topic)) {
      throw new Error(`Unknown topic: ${topic}`);
    }
    let value = parseValue(raw);
    if (topic === "capabilities" && typeof value === "string") {
      value = value.split(",").map((item) => item.trim()).filter((item) => item.length > 0);
    }
    if (topic === "model") {
      modelName = String(value);
    } else if (topic === "provider") {
      provider = String(value);
    } else {
      callParams[topic] = value;
    }
  }
  if (!("base_url" in callParams) && card.base_url !== undefined && card.base_url !== null && card.base_url !== unset) {
    callParams.base_url = card.base_url;
  }
  callParams.model = modelName;
  return {
    capability: capabilityId,
    card_id: String(card.card_id ?? capabilityId.split(".").at(-1)),
    provider,
    model: modelName,
    context_limit: resolveDefaultContextLength(modelName),
    call_params: callParams,
    api_key_env: String(card.api_key_env ?? ""),
  };
}

export const modelConfigurationFromCard = declarationFromCard;

function parseValue(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
