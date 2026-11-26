/**
 * Curated StepFun (阶跃星辰) catalog.
 *
 * Provenance — every number below is either read from a public StepFun page or
 * measured against the live gateway on 2026-11-26; nothing is guessed. The raw
 * evidence lives outside this repo in the research profile that produced it
 * (`research/providers/stepfun/report.md`, `raw/probe-results.json`,
 * `raw/ledger.jsonl`, 100 probes).
 *
 *   ids / context windows / capabilities
 *                        GET https://api.stepfun.com/v1/models (live 2026-11-26,
 *                        key sha256/12 f75b8966adea): each model object carries
 *                        `max_input_tokens`, `enable_vision_input`,
 *                        `enable_reason`, `supported_protocols` and (for
 *                        reasoning models) `reasoning_effort_support_list`.
 *                        Context numbers here are those `max_input_tokens`
 *                        values: 1024000 / 262144 / 32000.
 *   prices (CNY per 1M tokens)
 *                        platform.stepfun.com/docs/zh/guides/pricing/details.md
 *                        (API 定价, .com China list): input / output / cached
 *                        input. Converted to USD in models.ts.
 *   surface support      live probes 2026-11-26: `/step_plan/v1/chat/completions`
 *                        answered 200 for every catalogued model;
 *                        `/step_plan/v1/messages` answered 200 for every
 *                        catalogued model; `/step_plan/v1/responses` answered
 *                        200 only for step-3.7-flash / step-5-preview /
 *                        step-router-v1 and 400 `request_params_invalid`
 *                        ("this model is not enabled for the Responses API")
 *                        for step-3.5-flash. This plugin registers Chat
 *                        Completions only — see README § Surfaces.
 *
 * Deliberately NOT here (exclusion predicate in discovery.ts):
 *   - Audio / speech / search / GUI / image-edit / embeddings families
 *     (`step-tts-*`, `step-asr*`, `stepaudio-*`, `step-audio-*`,
 *     `step-1o-audio`, `dr-search-api`, `search-image`, `step-gui`).
 *   - Model Lab experiments (`step-gui`): free but concurrency 1, explicitly
 *     not guaranteed online — unsuitable as a coding-agent default.
 *   - Retired ids named on the deprecations page: step-2x-large,
 *     step-image-edit-2, step-1x-edit, step-1-8k, step-1-32k, step-1v-*,
 *     step-2-mini, step-1o-vision-32k, step-2-16k, step-3, step-1x-medium.
 *
 * `step-router-v1` is listed by `/v1/models`, but its listing row carries no
 * `reasoning_effort_support_list`, and the docs say the router ignores effort.
 * It is registered with `thinking: none` and a zero price plus a note: its
 * billing follows whichever engine it routes to, which the account usage APIs
 * do not itemise.
 */

import type { ThinkingLevelMap } from "@earendil-works/pi-ai";

/** StepFun speaks the OpenAI chat-completions shape on both channels. */
export type GatewayApi = "openai-completions";

/** Chinese yuan per 1M tokens (the currency the .com endpoint bills in). */
export interface CnyPrice {
  input: number;
  output: number;
  /** Cached-input rate; StepFun auto-enables prompt caching above 256 input tokens. */
  cacheRead: number;
}

/**
 * How a model exposes reasoning. StepFun has one documented shape: a top-level
 * `reasoning_effort` string with the values low/medium/high. `off` is NOT
 * documented on api.stepfun.com (it appears only on DashScope/vLLM surfaces),
 * and every bounded probe returned reasoning even when no effort was sent, so
 * the control is treated as forced-on: see models.ts for the level map.
 */
export type ThinkingControl = { kind: "none" } | { kind: "effort"; levels: ThinkingLevelMap };

export interface CatalogEntry {
  /** Exact StepFun model id, case-sensitive. */
  id: string;
  name: string;
  /** Total input window, measured from the live listing (`max_input_tokens`). */
  contextWindow: number;
  /**
   * Output ceiling published to pi. NOT a measured cap: the gateway's
   * `max_tokens` upper bound was never probed (that oracle would have generated
   * output if accepted, so it was deliberately not run). 16384 is pi's default
   * compaction reserve, so a request stays inside the window even where the
   * gateway enforces prompt_tokens + max_tokens <= contextWindow.
   */
  maxTokens: number;
  input: ("text" | "image")[];
  thinking: ThinkingControl;
  cny: CnyPrice;
  /** Human-readable caveat rendered into the README; pi's Model has no notes field. */
  priceNote?: string;
  /** Capability caveat with the same purpose. */
  note?: string;
}

/**
 * The three documented `reasoning_effort` values, with pi's level vocabulary
 * mapped onto them. `off` and the two extended levels are hidden (`null`), so
 * the picker cannot offer a switch this gateway does not implement. A request
 * for `off` clamps upward to `minimal` (mapped to `low`) rather than silently
 * sending pi's internal level name.
 */
export const STEPFUN_EFFORT: ThinkingLevelMap = {
  off: null,
  minimal: "low",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: null,
  max: null,
};

export const CATALOG: readonly CatalogEntry[] = [
  {
    id: "step-5-preview",
    name: "Step 5 Preview",
    contextWindow: 1_024_000, // live listing max_input_tokens, 2026-11-26
    maxTokens: 16_384,
    input: ["text", "image"],
    thinking: { kind: "effort", levels: STEPFUN_EFFORT },
    cny: { input: 7, output: 20, cacheRead: 0.7 }, // ¥/M, pricing page (China .com)
    priceNote: "¥7 / ¥20 / ¥0.70 per 1M (input / output / cached input); video input advertised but pi can attach only text and image",
    note: "video input is advertised by StepFun but pi cannot attach video; the model is advertised as accepting it",
  },
  {
    id: "step-3.7-flash",
    name: "Step 3.7 Flash",
    contextWindow: 262_144, // live listing max_input_tokens, 2026-11-26
    maxTokens: 16_384,
    input: ["text", "image"],
    thinking: { kind: "effort", levels: STEPFUN_EFFORT },
    cny: { input: 1.35, output: 8.1, cacheRead: 0.27 },
    priceNote: "¥1.35 / ¥8.10 / ¥0.27 per 1M (input / output / cached input); video input advertised but pi can attach only text and image",
    note: "video input is advertised by StepFun but pi cannot attach video; the model is advertised as accepting it",
  },
  {
    id: "step-3.5-flash",
    name: "Step 3.5 Flash",
    contextWindow: 262_144, // live listing max_input_tokens, 2026-11-26
    maxTokens: 16_384,
    input: ["text"],
    thinking: { kind: "effort", levels: STEPFUN_EFFORT },
    cny: { input: 0.7, output: 2.1, cacheRead: 0.14 },
    priceNote: "¥0.70 / ¥2.10 / ¥0.14 per 1M (input / output / cached input)",
  },
  {
    id: "step-3.5-flash-2603",
    name: "Step 3.5 Flash 2603",
    contextWindow: 262_144, // live listing max_input_tokens, 2026-11-26
    maxTokens: 16_384,
    input: ["text"],
    thinking: { kind: "effort", levels: STEPFUN_EFFORT },
    cny: { input: 0.7, output: 2.1, cacheRead: 0.14 },
    priceNote: "¥0.70 / ¥2.10 / ¥0.14 per 1M (input / output / cached input)",
    // Docs (step-3.5-flash guide) claim this variant accepts only low/high;
    // the live model listing says low/medium/high. The listing is the
    // machine-readable contract and wins here; the disagreement is recorded.
    note: "docs claim low/high only; the live listing advertises low/medium/high (2026-11-26) — measured medium acceptance is not conclusive because the gateway also accepts-and-ignores bogus effort values",
  },
  {
    id: "step-1o-turbo-vision",
    name: "Step 1o Turbo Vision",
    contextWindow: 32_000, // live listing max_input_tokens, 2026-11-26
    maxTokens: 16_384,
    input: ["text", "image"],
    thinking: { kind: "none" }, // enable_reason:false in the live listing
    cny: { input: 2.5, output: 8, cacheRead: 0.5 },
    priceNote: "¥2.50 / ¥8.00 / ¥0.50 per 1M (input / output / cached input); 60 images/request, ≤20 MB total",
    note: "video input is advertised by StepFun but pi cannot attach video; enable_reason is false in the live listing",
  },
  {
    id: "step-router-v1",
    name: "Step Router V1",
    contextWindow: 262_144, // live listing max_input_tokens, 2026-11-26
    maxTokens: 16_384,
    input: ["text"],
    thinking: { kind: "none" }, // no reasoning_effort_support_list in the live listing; docs say effort is ignored
    cny: { input: 0, output: 0, cacheRead: 0 },
    priceNote: "unpriced here: the router bills whichever engine it selects, and the account usage APIs do not itemise it; pi therefore reports $0.00 rather than an invented rate",
    note: "docs describe it as reachable through the Step Plan channel; it is also present in the /v1 listing",
  },
];

export const CATALOG_BY_ID: ReadonlyMap<string, CatalogEntry> = new Map(
  CATALOG.map((entry) => [entry.id, entry]),
);
