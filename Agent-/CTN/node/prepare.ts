// 提交者的准备：改工作区并追加一条记录。不提交。
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { storeDir } from "../file_system/location.ts";

const compressRemoveCount = 10;

type Meta = {
  kind: string;
  timeMs: number | null;
  sources: Record<string, string>;
  parent: string | null;
};

export type PrepareInput = {
  plugin: string;
  timeMs?: number | null;
  outputTokens?: number | null;
  id?: string;
  text?: string;
  source?: string;
  remove?: string;
  systemPrompt?: string;
  userInput?: string;
  promptOrder?: string;
  contextOrder?: string;
  modelIn?: string;
  modelOut?: string;
  parent?: string;
};

export type PrepareRecord = {
  id: string;
  code: string;
  plugin: string;
  kind: string;
  contextAdded: string[];
  contextRemoved: string[];
  contextRewritten: string[];
  systemPrompt: boolean;
  userInput: boolean;
  promptOrder: boolean;
  contextOrder: boolean;
  source: string | null;
  timeMs: number | null;
  outputTokens: number | null;
};

const contextId = /^[A-Za-z0-9._-]+$/;

function fail(message: string): never {
  throw new Error(message);
}

function withNewline(text: string): string {
  if (text.length === 0 || text.endsWith("\n")) {
    return text;
  }
  return `${text}\n`;
}

function readText(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

function loadMeta(): Meta {
  const path = join(storeDir(), "meta.json");
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      fail("meta.json 不是对象");
    }
    const record = parsed as Record<string, unknown>;
    const sources = record.sources;
    return {
      kind: typeof record.kind === "string" ? record.kind : "",
      timeMs: typeof record.timeMs === "number" ? record.timeMs : null,
      sources: sources !== null && typeof sources === "object" && !Array.isArray(sources)
        ? Object.fromEntries(Object.entries(sources).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
        : {},
      parent: typeof record.parent === "string" ? record.parent : null,
    };
  } catch (error) {
    if (error instanceof Error && error.message === "meta.json 不是对象") {
      throw error;
    }
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    if (code === "ENOENT") {
      fail("还没有 store。请先运行 npm run init");
    }
    fail(error instanceof SyntaxError ? "meta.json 不是合法的 JSON" : "meta.json 无法读取。请先运行 npm run init");
  }
}

function loadPlugins(): Record<string, string> {
  const path = join(storeDir(), "plugins.json");
  if (!existsSync(path)) {
    return {};
  }
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    fail("plugins.json 不是对象");
  }
  return Object.fromEntries(
    Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

function pluginCode(plugins: Record<string, string>, name: string): string {
  const existing = plugins[name];
  if (existing !== undefined) {
    return existing;
  }
  const used = Object.values(plugins).map((code) => Number(code)).filter((code) => Number.isInteger(code));
  const next = used.length === 0 ? 1 : Math.max(...used) + 1;
  const code = String(next).padStart(3, "0");
  plugins[name] = code;
  writeFileSync(join(storeDir(), "plugins.json"), `${JSON.stringify(plugins, null, 2)}\n`, "utf8");
  return code;
}

function nextSerial(code: string): number {
  const path = join(storeDir(), "prepare.jsonl");
  if (!existsSync(path)) {
    return 1;
  }
  const lines = readFileSync(path, "utf8").split("\n").filter((line) => line.trim().length > 0);
  let count = 0;
  for (const line of lines) {
    const parsed: unknown = JSON.parse(line);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as { code?: unknown; id?: unknown };
      const id = typeof record.id === "string" ? record.id : "";
      if (record.code === code || id.startsWith(`${code}-`)) {
        count += 1;
      }
    }
  }
  return count + 1;
}

function orderText(label: string, value: string): string {
  const ids = value.split(",").map((item) => item.trim()).filter((item) => item.length > 0);
  for (const id of ids) {
    if (!contextId.test(id)) {
      fail(`${label}里的 id 不合法: ${id}`);
    }
  }
  return ids.length === 0 ? "" : `${ids.join("\n")}\n`;
}

function optionalNumber(value: number | null | undefined, label: string): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (!Number.isFinite(value)) {
    fail(`${label}必须是数字`);
  }
  return value;
}

function inferKind(facts: {
  modelOut: boolean;
  handedToModel: boolean;
  removed: number;
  rewritten: number;
  added: number;
  systemPrompt: boolean;
  orderChanged: boolean;
}): string {
  if (facts.modelOut) {
    return "模型产出";
  }
  if (facts.handedToModel) {
    return "交给模型";
  }
  if (facts.removed >= compressRemoveCount) {
    return "压缩";
  }
  if (facts.removed >= 1) {
    return "过滤";
  }
  if (facts.rewritten > 0) {
    return "修改";
  }
  if (facts.added > 0 || facts.systemPrompt) {
    return "产生";
  }
  if (facts.orderChanged) {
    return "组合";
  }
  return "";
}

export function prepare(input: PrepareInput): string {
  const plugin = input.plugin.trim();
  if (plugin.length === 0) {
    fail("插件名不能为空");
  }
  if (!existsSync(join(storeDir(), "meta.json"))) {
    fail("还没有 store。请先运行 npm run init");
  }
  const removing = input.remove === undefined ? [] : input.remove.split(",").map((item) => item.trim()).filter((item) => item.length > 0);
  for (const id of removing) {
    if (!contextId.test(id)) {
      fail("要删除的 id 只能包含字母、数字、点、下划线和短横线");
    }
  }
  if (input.id !== undefined && removing.includes(input.id)) {
    fail("不能同时写入和删除同一条上下文");
  }

  const timeMs = optionalNumber(input.timeMs, "工作时间");
  const outputTokens = optionalNumber(input.outputTokens, "输出 token 数");
  const meta = loadMeta();
  meta.timeMs = timeMs;
  if (input.parent !== undefined) {
    meta.parent = input.parent;
  }

  const contextAdded: string[] = [];
  const contextRemoved: string[] = [];
  const contextRewritten: string[] = [];

  if (input.id !== undefined && !contextId.test(input.id)) {
    fail("上下文 id 只能包含字母、数字、点、下划线和短横线");
  }
  if (input.id !== undefined && input.text !== undefined) {
    const path = join(storeDir(), "context", `${input.id}.txt`);
    const next = withNewline(input.text);
    if (!existsSync(path)) {
      contextAdded.push(input.id);
    } else if (readFileSync(path, "utf8") !== next) {
      contextRewritten.push(input.id);
    }
    mkdirSync(join(storeDir(), "context"), { recursive: true });
    writeFileSync(path, next, "utf8");
  }
  if (input.id !== undefined && input.source !== undefined) {
    meta.sources[input.id] = input.source;
  }
  for (const id of removing) {
    contextRemoved.push(id);
    rmSync(join(storeDir(), "context", `${id}.txt`), { force: true });
    delete meta.sources[id];
  }

  let systemPrompt = false;
  if (input.systemPrompt !== undefined) {
    const path = join(storeDir(), "system_prompt.txt");
    const next = withNewline(input.systemPrompt);
    systemPrompt = readText(path) !== next;
    writeFileSync(path, next, "utf8");
  }
  let userInput = false;
  if (input.userInput !== undefined) {
    const path = join(storeDir(), "user_input.txt");
    const next = withNewline(input.userInput);
    userInput = readText(path) !== next;
    writeFileSync(path, next, "utf8");
  }
  let promptOrder = false;
  if (input.promptOrder !== undefined) {
    const path = join(storeDir(), "prompt_order.txt");
    const next = orderText("提示词顺序", input.promptOrder);
    promptOrder = readText(path) !== next;
    writeFileSync(path, next, "utf8");
  }
  let contextOrder = false;
  if (input.contextOrder !== undefined) {
    const path = join(storeDir(), "context_order.txt");
    const next = orderText("上下文顺序", input.contextOrder);
    contextOrder = readText(path) !== next;
    writeFileSync(path, next, "utf8");
  }
  if (input.modelIn !== undefined) {
    writeFileSync(join(storeDir(), "model-in.txt"), withNewline(input.modelIn), "utf8");
  }
  if (input.modelOut !== undefined) {
    writeFileSync(join(storeDir(), "model-out.txt"), withNewline(input.modelOut), "utf8");
  }

  const kind = inferKind({
    modelOut: input.modelOut !== undefined,
    handedToModel: input.modelIn !== undefined || userInput,
    removed: contextRemoved.length,
    rewritten: contextRewritten.length,
    added: contextAdded.length,
    systemPrompt,
    orderChanged: promptOrder || contextOrder,
  });
  meta.kind = kind;
  writeFileSync(join(storeDir(), "meta.json"), `${JSON.stringify(meta, null, 2)}\n`, "utf8");

  const plugins = loadPlugins();
  const code = pluginCode(plugins, plugin);
  const record: PrepareRecord = {
    id: `${code}-${nextSerial(code)}`,
    code,
    plugin,
    kind,
    contextAdded,
    contextRemoved,
    contextRewritten,
    systemPrompt,
    userInput,
    promptOrder,
    contextOrder,
    source: input.source ?? null,
    timeMs,
    outputTokens,
  };
  appendFileSync(join(storeDir(), "prepare.jsonl"), `${JSON.stringify(record)}\n`, "utf8");
  return record.id;
}

export function registerPlugins(names: string[]): Record<string, string> {
  const plugins = loadPlugins();
  for (const name of names) {
    const trimmed = name.trim();
    if (trimmed.length > 0) {
      pluginCode(plugins, trimmed);
    }
  }
  return plugins;
}
