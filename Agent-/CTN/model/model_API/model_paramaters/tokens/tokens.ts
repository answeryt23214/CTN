export const defaultImageTokenCost = 1500;

export type TextEstimator = (text: string) => number;
export type ImageEstimator = (message: Record<string, unknown>) => number;

export function estimateTextTokensRough(text: string): number {
  if (!text) {
    return 0;
  }
  const value = String(text);
  if (isAscii(value)) {
    return Math.floor((value.length + 3) / 4);
  }
  const dense = [...value].filter((char) => isCjkTokenDenseChar(char)).length;
  if (dense === 0) {
    return Math.floor((value.length + 3) / 4);
  }
  const sparse = value.length - dense;
  return dense + Math.floor((sparse + 3) / 4);
}

function isAscii(text: string): boolean {
  return /^[\u0000-\u007f]*$/.test(text);
}

function isCjkTokenDenseChar(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return (code >= 0x1100 && code <= 0x11ff)
    || (code >= 0x2e80 && code <= 0x9fff)
    || (code >= 0xa960 && code <= 0xa97f)
    || (code >= 0xac00 && code <= 0xd7af)
    || (code >= 0xf900 && code <= 0xfaff)
    || (code >= 0xff00 && code <= 0xffef);
}

export function estimateImageTokens(message: Record<string, unknown>, costPerImage = defaultImageTokenCost): number {
  let count = 0;
  const content = message.content;
  if (Array.isArray(content)) {
    count += content.filter((part) => isImagePart(part)).length;
  }
  const anthropicBlocks = message._anthropic_content_blocks;
  if (Array.isArray(anthropicBlocks)) {
    count += anthropicBlocks.filter((part) => isRecord(part) && part.type === "image").length;
  }
  if (isRecord(content) && content._multimodal === true) {
    const inner = content.content;
    if (Array.isArray(inner)) {
      count += inner.filter((part) => isRecord(part) && (part.type === "image" || part.type === "image_url")).length;
    }
  }
  return count * costPerImage;
}

function isImagePart(part: unknown): boolean {
  return isRecord(part) && (part.type === "image" || part.type === "image_url" || part.type === "input_image");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

export function estimateMessageTokensRough(message: unknown, textEstimator: TextEstimator = estimateTextTokensRough): number {
  if (!isRecord(message)) {
    return textEstimator(String(message));
  }
  const shadow: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(message)) {
    if (key === "_anthropic_content_blocks") {
      continue;
    }
    if (key !== "content") {
      shadow[key] = value;
      continue;
    }
    if (Array.isArray(value)) {
      shadow[key] = value.map((part) => {
        if (isImagePart(part)) {
          return { type: (part as Record<string, unknown>).type, image: "[stripped]" };
        }
        return part;
      });
    } else if (isRecord(value) && value._multimodal === true) {
      shadow[key] = value.text_summary ?? "";
    } else {
      shadow[key] = value;
    }
  }
  return textEstimator(String(shadow));
}

export function estimateMessagesTokensRough(
  messages: Record<string, unknown>[],
  textEstimator: TextEstimator = estimateTextTokensRough,
  imageEstimator: ImageEstimator = estimateImageTokens,
): number {
  let total = 0;
  for (const message of messages ?? []) {
    total += estimateMessageTokensRough(message, textEstimator);
    total += imageEstimator(message);
  }
  return total;
}

export function estimateToolTokensRough(tools: Record<string, unknown>[]): number {
  let totalChars = 0;
  for (const tool of tools ?? []) {
    if (!isRecord(tool)) {
      continue;
    }
    const functionValue = tool.function;
    const source = isRecord(functionValue) ? functionValue : tool;
    const name = source.name ?? "";
    const description = source.description ?? "";
    const parameters = source.parameters ?? {};
    if (typeof name === "string") {
      totalChars += name.length;
    }
    if (typeof description === "string") {
      totalChars += description.length;
    }
    try {
      totalChars += JSON.stringify(parameters).length;
    } catch {
      totalChars += String(parameters).length;
    }
  }
  return Math.floor((totalChars + 3) / 4);
}
