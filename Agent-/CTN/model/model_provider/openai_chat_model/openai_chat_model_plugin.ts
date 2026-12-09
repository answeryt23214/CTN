import { declarationFromCard } from "../card_profile.ts";
import { loadNamedCardAsync } from "../../model_runtime/model_main.ts";

export const cardConfig = {
  provider: "openai",
  interface: "openai_chat",
  model: "deepseek-flash",
  api_key_env: "OPENAI_API_KEY",
  organization_env: "OPENAI_ORGANIZATION",
  base_url: "https://api.deepseek.com",
  stream: true,
  parameters: {
    max_tokens: "UNSET",
    temperature: "UNSET",
    top_p: "UNSET",
    thinking_enable: "UNSET",
    reasoning_effort: "UNSET",
    parallel_tool_calls: "UNSET",
    tools: "UNSET",
    tool_choice: "UNSET",
  },
  client_kwargs: {},
  generate_kwargs: {},
  extra_body: {},
  card_id: "openai_chat_model",
  routes: ["openai_chat_model", "openai"],
};

export function load(kind: string, body: unknown, callParams: Record<string, unknown> | null = null): Promise<unknown> {
  return loadNamedCardAsync(cardConfig.card_id, kind, body, callParams);
}

export function loadAsync(kind: string, body: unknown, callParams: Record<string, unknown> | null = null): Promise<unknown> {
  return loadNamedCardAsync(cardConfig.card_id, kind, body, callParams);
}

export function capabilityProfile(capabilityId: string, changes: Array<[string, string]>) {
  return declarationFromCard(capabilityId, cardConfig, changes);
}
