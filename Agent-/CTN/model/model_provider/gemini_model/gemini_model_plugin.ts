import { declarationFromCard } from "../card_profile.ts";
import { loadNamedCardAsync } from "../../model_runtime/model_main.ts";

export const cardConfig = {
  provider: "gemini",
  interface: "gemini",
  model: "your-gemini-model",
  api_key_env: "GEMINI_API_KEY",
  base_url: "",
  stream: "UNSET",
  parameters: {
    max_tokens: "UNSET",
    temperature: "UNSET",
    top_p: "UNSET",
    tools: "UNSET",
    tool_choice: "UNSET",
  },
  client_kwargs: {},
  generate_kwargs: {},
  extra_body: {},
  card_id: "gemini_model",
  routes: ["gemini_model", "gemini"],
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
