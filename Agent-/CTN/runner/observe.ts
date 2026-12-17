// 记录 Agent 时，把脚本交上来的一行记进当前工作区。不提交。
import { prepare, type PrepareInput } from "../node/prepare.ts";

export type ContextReport = {
  type: "context";
  id: string;
  plugin: string;
  text: string;
  source?: string;
  timeMs?: number | null;
  outputTokens?: number | null;
};

export type OrderReport = {
  type: "order";
  contextOrder?: string;
  promptOrder?: string;
  plugin?: string;
  timeMs?: number | null;
  outputTokens?: number | null;
};

export type SystemReport = {
  type: "system";
  text: string;
  plugin?: string;
  timeMs?: number | null;
  outputTokens?: number | null;
};

export type ModelReport = {
  type: "model";
  text: string;
  plugin?: string;
  timeMs?: number | null;
  outputTokens?: number | null;
};

export type AnswerReport = {
  type: "answer";
  text: string;
};

export type ErrorReport = {
  type: "error";
  message: string;
};

export type Observation = {
  plugins: string[];
  answer: string;
  error: string;
  contextAdded: number;
  knownIds: Set<string>;
  lastSystem: string;
  lastContextOrder?: string;
  lastPromptOrder?: string;
};

export function beginObservation(plugins: string[]): Observation {
  return {
    plugins,
    answer: "",
    error: "",
    contextAdded: 0,
    knownIds: new Set(),
    lastSystem: "",
  };
}

export function recordTask(observation: Observation, task: string): void {
  const input: PrepareInput = {
    plugin: "task",
    userInput: task,
    timeMs: null,
    outputTokens: null,
  };
  prepare(input);
  remember(observation, input.plugin);
}

export function observeLine(observation: Observation, record: object): void {
  const line = record as Record<string, unknown>;
  if (line.type === "answer") {
    if (typeof line.text === "string") {
      observation.answer = line.text;
    }
    return;
  }
  if (line.type === "error") {
    if (typeof line.message === "string") {
      observation.error = line.message;
    }
    return;
  }
  if (line.type === "prepare") {
    const input = prepareInput(line);
    prepare(input);
    notePrepare(observation, input);
    return;
  }
  if (line.type === "context") {
    const input = contextInput(line);
    prepare(input);
    notePrepare(observation, input);
    return;
  }
  if (line.type === "order") {
    const input = orderInput(observation, line);
    if (unchangedOrder(observation, input)) {
      return;
    }
    prepare(input);
    rememberOrders(observation, input);
    remember(observation, input.plugin);
    return;
  }
  if (line.type === "system") {
    const text = requiredText(line.text, "system 行需要 text");
    if (text === observation.lastSystem) {
      return;
    }
    observation.lastSystem = text;
    const input: PrepareInput = {
      plugin: optionalName(line.plugin, "system"),
      systemPrompt: text,
      timeMs: optionalNumber(line.timeMs),
      outputTokens: optionalNumber(line.outputTokens),
    };
    prepare(input);
    remember(observation, input.plugin);
    return;
  }
  if (line.type === "model") {
    const input: PrepareInput = {
      plugin: optionalName(line.plugin, "model"),
      modelOut: requiredText(line.text, "model 行需要 text"),
      timeMs: optionalNumber(line.timeMs),
      outputTokens: optionalNumber(line.outputTokens),
    };
    prepare(input);
    remember(observation, input.plugin);
  }
}

function notePrepare(observation: Observation, input: PrepareInput): void {
  remember(observation, input.plugin);
  rememberOrders(observation, input);
  if (typeof input.id === "string" && input.id.length > 0) {
    observation.knownIds.add(input.id);
    observation.contextAdded += 1;
  }
}

function rememberOrders(observation: Observation, input: PrepareInput): void {
  if (input.contextOrder !== undefined) {
    observation.lastContextOrder = input.contextOrder;
  }
  if (input.promptOrder !== undefined) {
    observation.lastPromptOrder = input.promptOrder;
  }
}

function unchangedOrder(observation: Observation, input: PrepareInput): boolean {
  if (input.timeMs !== null || input.outputTokens !== null) {
    return false;
  }
  const contextSame = input.contextOrder === undefined || input.contextOrder === observation.lastContextOrder;
  const promptSame = input.promptOrder === undefined || input.promptOrder === observation.lastPromptOrder;
  return contextSame && promptSame;
}

function remember(observation: Observation, plugin: string): void {
  if (!observation.plugins.includes(plugin)) {
    observation.plugins.push(plugin);
  }
}

function contextInput(record: Record<string, unknown>): PrepareInput {
  const plugin = requiredName(record.plugin, "context 行需要 plugin");
  const source = typeof record.source === "string" && record.source.trim().length > 0 ? record.source.trim() : plugin;
  return {
    plugin,
    id: requiredName(record.id, "context 行需要 id"),
    text: requiredText(record.text, "context 行需要 text"),
    source,
    timeMs: optionalNumber(record.timeMs),
    outputTokens: optionalNumber(record.outputTokens),
  };
}

function orderInput(observation: Observation, record: Record<string, unknown>): PrepareInput {
  const contextOrder = optionalOrder(record.contextOrder, "contextOrder");
  const promptOrder = optionalOrder(record.promptOrder, "promptOrder");
  if (contextOrder === undefined && promptOrder === undefined) {
    throw new Error("order 行需要 contextOrder 或 promptOrder");
  }
  if (contextOrder !== undefined) {
    for (const id of contextOrder.split(",").map((item) => item.trim()).filter((item) => item.length > 0)) {
      if (!observation.knownIds.has(id)) {
        throw new Error(`order 里的 id 还没有上报: ${id}`);
      }
    }
  }
  return {
    plugin: optionalName(record.plugin, "order"),
    contextOrder,
    promptOrder,
    timeMs: optionalNumber(record.timeMs),
    outputTokens: optionalNumber(record.outputTokens),
  };
}

function prepareInput(record: Record<string, unknown>): PrepareInput {
  return {
    plugin: requiredName(record.plugin, "prepare 行需要 plugin"),
    timeMs: optionalNumber(record.timeMs),
    outputTokens: optionalNumber(record.outputTokens),
    id: optionalString(record.id),
    text: optionalString(record.text),
    source: optionalString(record.source),
    remove: optionalString(record.remove),
    systemPrompt: optionalString(record.systemPrompt),
    userInput: optionalString(record.userInput),
    promptOrder: optionalString(record.promptOrder),
    contextOrder: optionalString(record.contextOrder),
    modelIn: optionalString(record.modelIn),
    modelOut: optionalString(record.modelOut),
    parent: optionalString(record.parent),
  };
}

function requiredName(value: unknown, message: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(message);
  }
  return value.trim();
}

function requiredText(value: unknown, message: string): string {
  if (typeof value !== "string") {
    throw new Error(message);
  }
  return value;
}

function optionalName(value: unknown, fallback: string): string {
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  return fallback;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function optionalOrder(value: unknown, label: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new Error(`${label}必须是字符串`);
  }
  return value;
}

function optionalNumber(value: unknown): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  throw new Error("timeMs 和 outputTokens 必须是数字");
}
