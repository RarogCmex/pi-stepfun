/**
 * Provider assembly.
 *
 * Split out from `index.ts` so it loads under plain Node (and `node --test`):
 * everything here resolves through pi-ai's core entrypoint. The one symbol
 * that does not — `openAICompletionsApi`, which pi's loader serves from the
 * compat entrypoint — is injected by `index.ts` instead of imported here.
 */

import {
  createProvider,
  envApiKeyAuth,
  type ApiKeyAuth,
  type Provider,
  type ProviderStreams,
} from "@earendil-works/pi-ai";
import { fetchStepFunModels } from "./discovery.ts";
import {
  API_KEYS_URL,
  BASE_URL_ENV_VAR,
  buildModels,
  DEFAULT_BASE_URL,
  PLAN_BASE_URL,
  PROVIDER_ID,
  resolveBaseUrl,
  type GatewayApi,
} from "./models.ts";

export {
  API_KEYS_URL,
  BASE_URL_ENV_VAR,
  CHANNEL_ENV_VAR,
  DEFAULT_BASE_URL,
  FX_ENV_VAR,
  PLAN_BASE_URL,
  resolveBaseUrl,
  resolveChannel,
} from "./models.ts";

export const API_KEY_AUTH_NAME = "StepFun API key";
export const API_KEY_ENV_VAR = "STEPFUN_API_KEY";

/**
 * Standard stored-key-then-env resolution with two StepFun touches: a link to
 * the console during `/login`, and whitespace trimming on both paths. A key
 * pasted with a trailing newline is otherwise rejected with the same opaque 401
 * as a revoked key, which reads like an account problem rather than a stray
 * character.
 */
export function stepFunApiKeyAuth(): ApiKeyAuth {
  const base = envApiKeyAuth(API_KEY_AUTH_NAME, [API_KEY_ENV_VAR]);
  return {
    ...base,

    async login(interaction) {
      interaction.signal.throwIfAborted();
      interaction.notify({
        type: "info",
        message: "Create or copy a StepFun API key (console → 账号管理 → 接口密钥):",
        links: [{ url: API_KEYS_URL, label: "StepFun console" }],
      });
      const entered = await interaction.prompt({
        type: "secret",
        message: API_KEY_AUTH_NAME,
        placeholder: "API key",
      });
      interaction.signal.throwIfAborted();
      const key = entered.trim();
      if (!key) throw new Error("No API key entered.");
      return { type: "api_key", key };
    },

    async resolve(input) {
      const resolved = await base.resolve(input);
      const key = resolved?.auth.apiKey?.trim();
      if (!resolved || !key) return undefined;
      return { ...resolved, auth: { ...resolved.auth, apiKey: key } };
    },
  };
}

/**
 * Build the `stepfun` provider.
 *
 * `models` is the curated baseline, always present and never network-dependent.
 * `fetchModels` layers live discovery on top: pi merges the overlay per id,
 * persists it through its own ModelsStore and restores it offline, so a new
 * chat id shows up without a catalog edit while a failed listing degrades to
 * the baseline.
 *
 * Only the OpenAI Chat Completions surface is registered. The gateway also
 * serves Anthropic Messages and OpenAI Responses; both were measured on
 * 2026-11-26 and both are deliberately left out (README § Surfaces records the
 * three-state table and the reasons). `STEPFUN_CHANNEL` selects the billing
 * channel, not the wire protocol.
 */
export function buildStepFunProvider(
  api: ProviderStreams,
  baseUrl: string = resolveBaseUrl(),
): Provider<GatewayApi> {
  return createProvider<GatewayApi>({
    id: PROVIDER_ID,
    name: "StepFun",
    baseUrl,
    auth: { apiKey: stepFunApiKeyAuth() },
    models: buildModels(baseUrl),
    fetchModels: (context) => fetchStepFunModels(baseUrl, context),
    api: { "openai-completions": api },
  });
}
