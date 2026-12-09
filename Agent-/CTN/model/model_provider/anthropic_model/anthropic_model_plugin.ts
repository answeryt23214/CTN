import { declarationFromCard } from "../card_profile.ts";
import { loadNamedCardAsync } from "../../model_runtime/model_main.ts";

export const cardConfig = {
  provider: "anthropic",
  interface: "anthropic",
  model: "claude-opus-5",
  api_key_env: "ANTHROPIC_API_KEY",
  base_url: "https://api.anthropic.com",
  stream: "UNSET",
  parameters: {
    max_tokens: 128000,
    temperature: "UNSET",
    top_p: "UNSET",
    tools: "UNSET",
    tool_choice: "UNSET",
  },
  client_kwargs: {},
  generate_kwargs: {},
  extra_body: {},
  card_id: "anthropic_model",
  routes: ["anthropic_model", "anthropic"],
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
