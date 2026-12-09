export const defaultFallbackContext = 256_000;
export const minimumContextLength = 64_000;
export const maxRecoveries = 4;

const contextProbeTiers = [256_000, 128_000, 64_000, 32_000, 16_000, 8_000];

const contextLimitPatterns = [
  /max_model_len\s*(?:is\s*)?[:=(]?\s*(\d{4,})/,
  /maximum model length\s*(?:is\s*)?[:=(]?\s*(\d{4,})/,
  /(?:max(?:imum)?|limit)\s*(?:context\s*)?(?:length|size|window)?\s*(?:is|of|:)?\s*(\d{4,})/,
  /context\s*(?:length|size|window)\s*(?:is|of|:)?\s*(\d{4,})/,
  /(\d{4,})\s*(?:token)?\s*(?:context|limit)/,
  />\s*(\d{4,})\s*(?:max|limit|token)/,
  /(\d{4,})\s*(?:max(?:imum)?)\b/,
];

const defaultContextLengths: Record<string, number> = {
  "claude-fable-5-1": 1_000_000,
  "claude-fable-5": 1_000_000,
  "claude-fable": 1_000_000,
  "claude-opus-5": 1_000_000,
  "claude-sonnet-5": 1_000_000,
  "claude-opus-4-8": 1_000_000,
  "claude-opus-4.8": 1_000_000,
  "claude-opus-4-7": 1_000_000,
  "claude-opus-4.7": 1_000_000,
  "claude-opus-4-6": 1_000_000,
  "claude-sonnet-4-6": 1_000_000,
  "claude-opus-4.6": 1_000_000,
  "claude-sonnet-4.6": 1_000_000,
  claude: 200_000,
  "gpt-5.6-luna": 1_050_000,
  "gpt-5.6-terra": 1_050_000,
  "gpt-5.6-sol": 1_050_000,
  "gpt-5.5": 1_050_000,
  "gpt-5.4-nano": 400_000,
  "gpt-5.4-mini": 400_000,
  "gpt-5.4": 1_050_000,
  "gpt-5.3-codex-spark": 128_000,
  "gpt-5.1-chat": 128_000,
  "gpt-5": 400_000,
  "gpt-4.1": 1_047_576,
  "gpt-4": 128_000,
  gemini: 1_048_576,
  "gemma-4": 256_000,
  gemma4: 256_000,
  "gemma-4-31b": 256_000,
  "gemma-3": 131_072,
  gemma: 8_192,
  "deepseek-v4-pro": 1_048_576,
  "deepseek-v4-flash": 1_048_576,
  "deepseek-flash": 1_048_576,
  "deepseek-chat": 1_000_000,
  "deepseek-reasoner": 1_000_000,
  deepseek: 128_000,
  llama: 131_072,
  "qwen3.6-plus": 1_048_576,
  "qwen3.7-plus": 1_048_576,
  "qwen3-coder-plus": 1_000_000,
  "qwen3-coder": 262_144,
  "qwen3-max": 262_144,
  qwen: 131_072,
  "minimax-m3": 1_000_000,
  minimax: 204_800,
  "glm-5.2": 1_048_576,
  glm: 202_752,
  "grok-composer": 200_000,
  "grok-build-latest": 500_000,
  "grok-build": 256_000,
  "grok-code-fast": 256_000,
  "grok-2-vision": 8_192,
  "grok-4-fast": 2_000_000,
  "grok-4.20": 2_000_000,
  "grok-4.5": 500_000,
  "grok-4.3": 1_000_000,
  "grok-4": 256_000,
  "grok-3": 131_072,
  "grok-2": 131_072,
  grok: 131_072,
  "kimi-k3": 1_048_576,
  kimi: 262_144,
  "solar-open2": 262_144,
  "solar-pro3": 131_072,
  "solar-pro2": 65_536,
  "solar-mini": 32_768,
  "hy3-preview": 262_144,
  hy3: 262_144,
  nemotron: 131_072,
  trinity: 262_144,
  elephant: 262_144,
  "qwen/qwen3.5-397b-a17b": 131_072,
  "qwen/qwen3.5-35b-a3b": 131_072,
  "deepseek-ai/deepseek-v3.2": 65_536,
  "moonshotai/kimi-k2.5": 262_144,
  "moonshotai/kimi-k2.6": 262_144,
  "moonshotai/kimi-k2-thinking": 262_144,
  "minimaxai/minimax-m2.5": 204_800,
  "xiaomimimo/mimo-v2-flash": 262_144,
  "mimo-v2-pro": 1_048_576,
  "mimo-v2.5-pro": 1_048_576,
  "mimo-v2.5": 1_048_576,
  "mimo-v2-omni": 262_144,
  "mimo-v2-flash": 262_144,
  "zai-org/glm-5": 202_752,
};

export type RequestRecord = Record<string, unknown>;

export function resolveDefaultContextLength(model: string): number {
  const modelLower = String(model ?? "").toLowerCase();
  const keys = Object.keys(defaultContextLengths).sort((left, right) => right.length - left.length);
  for (const key of keys) {
    if (modelLower.includes(key)) {
      return defaultContextLengths[key] ?? defaultFallbackContext;
    }
  }
  return defaultFallbackContext;
}

export function recoverMissingContextLength(_error: unknown, request: RequestRecord): null {
  if (typeof request.context_length !== "number") {
    const fallback = resolveDefaultContextLength(String(request.model ?? "unknown/model"));
    if (fallback >= 1) {
      request.context_length = fallback;
    }
  }
  return null;
}

export function getNextContextProbeTier(currentLength: number): number | null {
  for (const contextLength of contextProbeTiers) {
    if (contextLength < currentLength) {
      return contextLength;
    }
  }
  return null;
}

export function recoverContextProbeTier(_error: unknown, request: RequestRecord): RequestRecord | null {
  const current = request.context_length;
  if (typeof current !== "number") {
    return null;
  }
  const lower = getNextContextProbeTier(current);
  if (typeof lower === "number" && lower >= 1) {
    return { ...request, context_length: lower };
  }
  return null;
}

export function parseContextLimitFromError(errorMessage: string): number | null {
  const errorLower = String(errorMessage ?? "").toLowerCase();
  for (const pattern of contextLimitPatterns) {
    const match = pattern.exec(errorLower);
    if (match === null) {
      continue;
    }
    const contextLimit = Number(match[1]);
    if (contextLimit >= 1024 && contextLimit <= 10_000_000) {
      return contextLimit;
    }
  }
  return null;
}

export function resolveLowerContextLimitFromError(errorMessage: string, currentContextLength: number): number | null {
  const parsedLimit = parseContextLimitFromError(errorMessage);
  if (parsedLimit !== null && parsedLimit < currentContextLength) {
    return parsedLimit;
  }
  return null;
}

export function recoverLowerContextFromError(error: unknown, request: RequestRecord): RequestRecord | null {
  const current = request.context_length;
  if (typeof current !== "number") {
    return null;
  }
  const lower = resolveLowerContextLimitFromError(String(error), current);
  if (typeof lower === "number" && lower >= 1) {
    return { ...request, context_length: lower };
  }
  return null;
}

export function parseAvailableOutputTokensFromError(errorMessage: string): number | null {
  const errorLower = String(errorMessage ?? "").toLowerCase();
  if (!looksLikeOutputCapError(errorLower)) {
    return null;
  }
  const rangeMatch = /range of max_tokens should be\s*\[\s*\d+\s*,\s*(\d+)\s*\]/.exec(errorLower);
  if (rangeMatch !== null) {
    const outputLimit = Number(rangeMatch[1]);
    return outputLimit >= 1 ? outputLimit : null;
  }
  for (const pattern of [/available_tokens[:\s]+(\d+)/, /available\s+tokens[:\s]+(\d+)/, /=\s*(\d+)\s*$/]) {
    const match = pattern.exec(errorLower);
    if (match !== null) {
      const available = Number(match[1]);
      if (available >= 1) {
        return available;
      }
    }
  }
  const contextMatch = /maximum context length is (\d+)/.exec(errorLower);
  const partsMatch = /\((\d+)\s+of text input,\s*(\d+)\s+of tool input,\s*(\d+)\s+in the output\)/.exec(errorLower);
  if (contextMatch !== null && partsMatch !== null) {
    const available = Number(contextMatch[1]) - Number(partsMatch[1]) - Number(partsMatch[2]);
    if (available >= 1) {
      return available;
    }
  }
  const contextTokens = /maximum context length is (\d+)\s*token/.exec(errorLower);
  const promptCharacters = /prompt contains (\d+)\s*character/.exec(errorLower);
  if (contextTokens !== null && promptCharacters !== null) {
    const estimatedInput = Math.floor((Number(promptCharacters[1]) + 2) / 3);
    const available = Number(contextTokens[1]) - estimatedInput;
    if (available >= 1) {
      return available;
    }
  }
  const promptTokens = /prompt contains (?:at least )?(\d+)\s*input tokens/.exec(errorLower);
  if (contextTokens !== null && promptTokens !== null) {
    const available = Number(contextTokens[1]) - Number(promptTokens[1]);
    if (available >= 1) {
      return available;
    }
  }
  return null;
}

export function isOutputCapError(errorMessage: string): boolean {
  const errorLower = String(errorMessage ?? "").toLowerCase();
  const mentionsOutputParameter = ["max_tokens", "max_output_tokens", "max_completion_tokens"].some((name) => errorLower.includes(name));
  if (!mentionsOutputParameter) {
    return false;
  }
  const outputCapSignal = errorLower.includes("range of max_tokens should be")
    || errorLower.includes("available_tokens")
    || errorLower.includes("available tokens")
    || (errorLower.includes("in the output") && errorLower.includes("maximum context length"))
    || (errorLower.includes("requested") && errorLower.includes("output tokens"))
    || errorLower.includes("should be")
    || errorLower.includes("less than or equal")
    || errorLower.includes("must be");
  if (!outputCapSignal) {
    return false;
  }
  const inputOverflowSignal = [
    "input is too long",
    "prompt is too long",
    "prompt too long",
    "input token",
    "prompt length",
    "prompt contains",
    "reduce the length",
  ].some((phrase) => errorLower.includes(phrase));
  return !inputOverflowSignal;
}

function looksLikeOutputCapError(errorLower: string): boolean {
  return (errorLower.includes("max_tokens") && (errorLower.includes("available_tokens") || errorLower.includes("available tokens")))
    || (errorLower.includes("in the output") && errorLower.includes("maximum context length"))
    || (errorLower.includes("maximum context length") && errorLower.includes("requested") && errorLower.includes("output tokens"))
    || errorLower.includes("range of max_tokens should be");
}

export function recoverOutputTokenCap(error: unknown, request: RequestRecord): RequestRecord | null {
  const message = String(error);
  if (!isOutputCapError(message)) {
    return null;
  }
  const available = parseAvailableOutputTokensFromError(message);
  if (typeof available === "number" && available >= 1) {
    return { ...request, max_tokens: available };
  }
  return null;
}

export function recoverRequest(error: unknown, request: RequestRecord): RequestRecord | null {
  recoverMissingContextLength(error, request);
  const lowered = recoverLowerContextFromError(error, request);
  if (lowered !== null) {
    return lowered;
  }
  const output = recoverOutputTokenCap(error, request);
  if (output !== null) {
    return output;
  }
  return recoverContextProbeTier(error, request);
}

export async function withRecovery<T>(
  payload: RequestRecord,
  send: (request: RequestRecord) => Promise<T>,
): Promise<T> {
  let request = { ...payload };
  if (typeof request.context_length !== "number") {
    request.context_length = resolveDefaultContextLength(String(request.model ?? ""));
  }
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 1 + maxRecoveries; attempt += 1) {
    try {
      return await send(request);
    } catch (error) {
      lastError = error;
      const recovered = recoverRequest(error, request);
      if (recovered === null) {
        throw error;
      }
      request = recovered;
    }
  }
  throw lastError;
}
