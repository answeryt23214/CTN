/**
 * 从 dsh 的 baseline-headless.yml 里读模型参数，CTN 的 acceptor 那一遍照它调用。
 * 与 Lab/dsh/run-deepsearch.mjs 的同名函数保持一致。
 */
import { readFileSync } from "node:fs";

const officialOrigin = "https://api.deepseek.com";
const defaultMessagesRoot = "https://api.deepseek.com/anthropic";
const defaultMaxTokens = 256000;
const efforts = ["off", "low", "high", "max"];

export async function resolveModelCall(profilePath) {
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
  const baseUrl = messagesRoot(llm.baseURL);
  const reasoningEffort = effortOf(llm.thinking, llm.reasoningEffort);
  const configured = positiveInt(llm.maxTokens, "maxTokens") ?? defaultMaxTokens;
  const maxTokens = await listedMaxTokens(baseUrl, model, configured, process.env[apiKeyEnv]);
  return { interfaceName: "anthropic", model, baseUrl, maxTokens, reasoningEffort, apiKeyEnv };
}

function messagesRoot(configured) {
  const raw = configured && configured.length > 0 ? configured : process.env.DEEPSEEK_BASE_URL;
  const baseUrl = raw && raw.length > 0 ? raw : defaultMessagesRoot;
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error(`base_url 无法解析: ${baseUrl}`);
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("base_url 必须是不带凭据、查询或片段的 HTTP(S) 根地址");
  }
  return baseUrl.replace(/\/+$/u, "");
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

async function listedMaxTokens(baseUrl, model, cap, apiKey) {
  if (new URL(baseUrl).origin !== officialOrigin || apiKey === undefined || apiKey.length === 0) {
    return cap;
  }
  try {
    const response = await fetch(`${officialOrigin}/models`, {
      headers: { "x-api-key": apiKey },
      redirect: "error",
    });
    if (!response.ok) {
      return cap;
    }
    const body = await response.json();
    const rows = Array.isArray(body?.data) ? body.data : [];
    const row = rows.find((item) => item !== null && typeof item === "object" && item.id === model);
    const listed = row?.max_output_tokens;
    if (typeof listed === "number" && Number.isSafeInteger(listed) && listed > 0) {
      return Math.min(cap, listed);
    }
    return cap;
  } catch {
    return cap;
  }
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
