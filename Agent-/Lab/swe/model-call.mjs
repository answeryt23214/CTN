// 从 dsh 配置读取两种 Harness 共用的模型名和推理强度。
import { readFileSync } from "node:fs";

const defaultMaxTokens = 256000;
const efforts = ["off", "low", "high", "max"];

export function resolveModelCall(profilePath) {
  const profileText = readFileSync(profilePath, "utf8");
  const selection = pluginConfig(profileText, "agent-default-model");
  const provider = selection.provider;
  const model = selection.model;
  if (provider !== "deepseek-official") {
    throw new Error(`headless 的 provider ${provider ?? ""} 没有对应的模型接口`);
  }
  if (model === undefined || model.length === 0) {
    throw new Error("agent-default-model 缺少 model");
  }
  const llm = pluginConfig(profileText, "llm-deepseek");
  const apiKeyEnv = llm.apiKeyEnv && llm.apiKeyEnv.length > 0 ? llm.apiKeyEnv : "DEEPSEEK_API_KEY";
  const reasoningEffort = effortOf(llm.thinking, llm.reasoningEffort);
  const maxTokens = positiveInt(llm.maxTokens, "maxTokens") ?? defaultMaxTokens;
  return { model, maxTokens, reasoningEffort, apiKeyEnv };
}

function effortOf(thinking, reasoningEffort) {
  if (thinking !== undefined && thinking !== "enabled" && thinking !== "disabled") {
    throw new Error(`thinking 只能是 enabled 或 disabled，收到 ${thinking}`);
  }
  if (reasoningEffort !== undefined && !efforts.includes(reasoningEffort)) {
    throw new Error(`reasoningEffort 只能是 off、low、high、max，收到 ${reasoningEffort}`);
  }
  if (thinking === "disabled") {
    if (reasoningEffort !== undefined && reasoningEffort !== "off") {
      throw new Error("thinking 为 disabled 时 reasoningEffort 只能是 off");
    }
    return "off";
  }
  return reasoningEffort ?? "high";
}

function positiveInt(value, name) {
  if (value === undefined || value.length === 0) {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} 必须是正整数`);
  }
  return parsed;
}

function pluginConfig(text, id) {
  const config = {};
  let active = false;
  let found = false;
  let inConfig = false;
  for (const line of text.split(/\r?\n/)) {
    const idLine = line.match(/^- id:\s*(.+?)\s*$/);
    if (idLine) {
      if (active) {
        return config;
      }
      active = unquote(idLine[1]) === id;
      found = found || active;
      inConfig = false;
      continue;
    }
    if (!active) {
      continue;
    }
    if (/^  config:\s*$/.test(line)) {
      inConfig = true;
      continue;
    }
    if (!line.startsWith("    ")) {
      if (line.trim() !== "" && !line.trim().startsWith("#")) {
        inConfig = false;
      }
      continue;
    }
    if (!inConfig) {
      continue;
    }
    const field = line.match(/^    ([A-Za-z0-9_]+):\s*(.*)$/);
    if (field === null) {
      continue;
    }
    const value = field[2].trim();
    if (value === "" || value === "|" || value === ">" || value.startsWith("[") || value.startsWith("{")) {
      continue;
    }
    config[field[1]] = unquote(value);
  }
  if (!found) {
    throw new Error(`配置里没有 ${id}`);
  }
  return config;
}

function unquote(value) {
  const text = value.trim();
  if ((text.startsWith("'") && text.endsWith("'")) || (text.startsWith("\"") && text.endsWith("\""))) {
    return text.slice(1, -1);
  }
  return text;
}
