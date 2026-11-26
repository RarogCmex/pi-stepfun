/**
 * Catalog → pi `Model` conversion, endpoint/channel resolution and the shared
 * request-shape compat table.
 *
 * Three things pi cannot infer for StepFun:
 *
 *  1. Currency. StepFun bills in CNY; pi's `ModelCost` is USD per million
 *     tokens. Conversion uses the house-wide dated rate (the same constant the
 *     other CNY-billed siblings use) so cost reports stay comparable, and is
 *     overridable per session because a stale hard-coded rate is a silently
 *     wrong cost report.
 *
 *  2. Channel. One API key reaches two independent billing channels: the
 *     pay-as-you-go `/v1` surface and the Step Plan `/step_plan/v1` surface.
 *     `STEPFUN_CHANNEL=plan` moves the whole catalog; the default stays pay-as-
 *     you-go. An unrecognised value fails open to the default rather than
 *     refusing to register.
 *
 *  3. Request shape. `api.stepfun.com` matches none of pi's auto-detection
 *     branches, so the detected defaults are wrong in three places: pi would
 *     send `max_completion_tokens` instead of the documented `max_tokens`,
 *     send a `store` field the docs never mention, and offer an `off` thinking
 *     level the gateway does not implement. Every flag below is pinned.
 */

import type { Model, ModelCost, OpenAICompletionsCompat } from "@earendil-works/pi-ai";
import {
  CATALOG,
  type CatalogEntry,
  type CnyPrice,
  type GatewayApi,
} from "./catalog.ts";

export type { GatewayApi } from "./catalog.ts";

export const PROVIDER_ID = "stepfun";

/** Pay-as-you-go OpenAI-compatible channel (the default). */
export const DEFAULT_BASE_URL = "https://api.stepfun.com/v1";
/** Step Plan subscription channel, selected by `STEPFUN_CHANNEL=plan`. */
export const PLAN_BASE_URL = "https://api.stepfun.com/step_plan/v1";

export const BASE_URL_ENV_VAR = "STEPFUN_BASE_URL";
export const CHANNEL_ENV_VAR = "STEPFUN_CHANNEL";
export const FX_ENV_VAR = "STEPFUN_CNY_PER_USD";

/**
 * Key/account console. Deliberately the console root rather than a guessed deep
 * link: the docs describe keys under 开放平台 → 账号管理 → 接口密钥 without
 * publishing a stable URL in the research profile.
 */
export const API_KEYS_URL = "https://platform.stepfun.com/";

/**
 * CNY per 1 USD — the shared house rate, dated 2026-09-15 (see
 * `pi-bigmodel/models.ts`). Adopted rather than a fresh quote so sibling cost
 * reports stay comparable; override with `STEPFUN_CNY_PER_USD`.
 */
export const DEFAULT_CNY_PER_USD = 6.7252;

/** Precision that keeps a sub-cent CNY tier non-zero after conversion. */
const USD_DECIMALS = 1e6;

export type StepFunChannel = "pay" | "plan";

type EnvReader = (name: string) => string | undefined;

const processEnv: EnvReader = (name) =>
  typeof process !== "undefined" ? process.env?.[name] : undefined;

/**
 * Resolve the billing channel. Only the exact (trimmed, lower-case) value
 * `plan` selects Step Plan; every other value — including `pay`, a blank
 * string and an unrecognised switch — keeps the default pay-as-you-go channel.
 * Failing open here means a typo disables the plugin's channel switch rather
 * than its registration.
 */
export function resolveChannel(env: EnvReader = processEnv): StepFunChannel {
  return env(CHANNEL_ENV_VAR)?.trim().toLowerCase() === "plan" ? "plan" : "pay";
}

/**
 * Endpoint for the resolved channel, with an explicit `STEPFUN_BASE_URL`
 * escape hatch for a proxy or mirror. The override wins over the channel so a
 * self-hosted gateway can still be pointed at.
 */
export function resolveBaseUrl(env: EnvReader = processEnv): string {
  const override = env(BASE_URL_ENV_VAR)?.trim().replace(/\/+$/, "");
  if (override) return override;
  return resolveChannel(env) === "plan" ? PLAN_BASE_URL : DEFAULT_BASE_URL;
}

export function cnyPerUsd(env: EnvReader = processEnv): number {
  const parsed = Number.parseFloat(env(FX_ENV_VAR) ?? "");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_CNY_PER_USD;
}

export function cnyToUsd(cny: number, rate: number): number {
  return Math.round((cny / rate) * USD_DECIMALS) / USD_DECIMALS;
}

function toCost(cny: CnyPrice, rate: number): ModelCost {
  return {
    input: cnyToUsd(cny.input, rate),
    output: cnyToUsd(cny.output, rate),
    cacheRead: cnyToUsd(cny.cacheRead, rate),
    // StepFun publishes no separate cache-write price.
    cacheWrite: 0,
  };
}

/**
 * Compatibility flags for the StepFun chat-completions gateway on both
 * channels. Each line restores a documented behaviour or suppresses one pi
 * would otherwise invent from an unrecognised host:
 *
 *  - maxTokensField        the docs' Chat API takes `max_tokens`; pi's
 *                          auto-detect would choose `max_completion_tokens`.
 *  - thinkingFormat        "openai" → a top-level `reasoning_effort` string,
 *                          exactly StepFun's knob.
 *  - supportsReasoningEffort
 *                          explicit, so pi always states one of the documented
 *                          effort levels for reasoning models.
 *  - supportsDeveloperRole auto-detect is false for this host already; pinned
 *                          so a future host rule cannot turn it on.
 *  - supportsStore         `store` is not in the docs; suppress it.
 *  - supportsLongCacheRetention
 *                          prompt-cache retention is not documented; suppress
 *                          `prompt_cache_retention`.
 *  - supportsStrictMode    not documented; keep `strict` off tool definitions.
 *  - supportsUsageInStreaming / supportsFinishReason
 *                          usage and finish_reason were measured in the live
 *                          probe bodies (2026-11-26); leave them on so token
 *                          accounting and stop reasons work.
 */
export const CHAT_COMPAT: OpenAICompletionsCompat = {
  maxTokensField: "max_tokens",
  thinkingFormat: "openai",
  supportsReasoningEffort: true,
  supportsDeveloperRole: false,
  supportsStore: false,
  supportsLongCacheRetention: false,
  supportsStrictMode: false,
  supportsUsageInStreaming: true,
  supportsFinishReason: true,
  requiresToolResultName: false,
  requiresAssistantAfterToolResult: false,
  requiresNonNullAssistantContent: false,
  requiresToolsWithToolHistory: false,
  requiresThinkingAsText: false,
};

export type StepFunModel = Model<GatewayApi>;

export function entryToModel(
  entry: CatalogEntry,
  baseUrl: string,
  rate: number = cnyPerUsd(),
): StepFunModel {
  const reasoning = entry.thinking.kind === "effort";
  const model: Model<GatewayApi> = {
    id: entry.id,
    name: entry.name,
    api: "openai-completions",
    provider: PROVIDER_ID,
    baseUrl,
    reasoning,
    input: entry.input,
    cost: toCost(entry.cny, rate),
    contextWindow: entry.contextWindow,
    maxTokens: entry.maxTokens,
    compat: { ...CHAT_COMPAT },
  };
  // An unmeasured/absent control gets no map at all: shipping a map next to
  // `reasoning: false` would be a claim that contradicts itself, and an
  // omitted map also stops pi from leaking its internal level names.
  if (entry.thinking.kind === "effort") model.thinkingLevelMap = entry.thinking.levels;
  return model;
}

export function buildModels(
  baseUrl: string = resolveBaseUrl(),
  rate: number = cnyPerUsd(),
): StepFunModel[] {
  return CATALOG.map((entry) => entryToModel(entry, baseUrl, rate));
}

/**
 * Output ceiling used wherever the gateway's real cap is unmeasured. Equal to
 * pi's default compaction reserve, so the shared-window arithmetic holds even
 * on a gateway that enforces prompt + max_tokens <= contextWindow.
 */
export const UNMEASURED_MAX_TOKENS = 16_384;

/**
 * Family heuristics for an id the curated catalog has never seen. These are
 * derived from the verified families' live-listing capabilities, never from a
 * new price: an unknown id gets zero cost (pi shows $0.00 rather than an
 * invented number) and no thinking control (its effort support is unmeasured).
 */
const FAMILY_RULES: ReadonlyArray<{
  pattern: RegExp;
  contextWindow: number;
  input: ("text" | "image")[];
}> = [
  { pattern: /^step-5(?:[-.]|$)/i, contextWindow: 1_024_000, input: ["text", "image"] },
  { pattern: /^step-3\.7(?:[-.]|$)/i, contextWindow: 262_144, input: ["text", "image"] },
  { pattern: /^step-3\.5-flash-2603(?:[-.]|$)/i, contextWindow: 262_144, input: ["text"] },
  { pattern: /^step-3\.5(?:[-.]|$)/i, contextWindow: 262_144, input: ["text"] },
  // An unseen step-3.x point release gets the verified family window but only
  // text: advertising an unmeasured image input lets pi send a part the gateway
  // may silently drop.
  { pattern: /^step-3\./i, contextWindow: 262_144, input: ["text"] },
  { pattern: /^step-router(?:[-.]|$)/i, contextWindow: 262_144, input: ["text"] },
  { pattern: /^step-1o-turbo-vision(?:[-.]|$)/i, contextWindow: 32_000, input: ["text", "image"] },
];

export const UNKNOWN_MODEL_DEFAULTS = {
  contextWindow: 32_768,
  maxTokens: UNMEASURED_MAX_TOKENS,
} as const;

export function guessContextWindow(id: string): number {
  const match = FAMILY_RULES.find((rule) => rule.pattern.test(id));
  return match ? match.contextWindow : UNKNOWN_MODEL_DEFAULTS.contextWindow;
}

export function guessInput(id: string): ("text" | "image")[] {
  const match = FAMILY_RULES.find((rule) => rule.pattern.test(id));
  return match ? [...match.input] : ["text"];
}

const ZERO_COST: ModelCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export function unknownModelToModel(id: string, baseUrl: string): StepFunModel {
  const model: StepFunModel = {
    id,
    name: id,
    api: "openai-completions",
    provider: PROVIDER_ID,
    baseUrl,
    reasoning: false,
    input: guessInput(id),
    cost: { ...ZERO_COST },
    contextWindow: guessContextWindow(id),
    maxTokens: UNMEASURED_MAX_TOKENS,
    compat: { ...CHAT_COMPAT },
  };
  return model;
}
