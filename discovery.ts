/**
 * Live model discovery — the dynamic half of a curated catalog.
 *
 * `GET {base}/models` is authenticated on StepFun (an unauthenticated request
 * answers 401 `invalid_api_key`, measured 2026-11-26), so the overlay resolves
 * the effective key from pi's refresh context first and falls back to
 * `STEPFUN_API_KEY`.
 *
 * The overlay is deliberately **additive** and **unknowns-only**: known ids keep
 * their curated windows/prices/caps, and a failed or empty listing leaves the
 * baseline untouched instead of emptying the picker.
 *
 * Exclusion is one predicate, applied identically at parse time and to every
 * future refresh: **known = registered ∪ deliberately excluded**, alias-
 * normalised (trim + lower case). That way a retired id cannot slip back in if
 * it stops matching the family regex, and neither can an audio/search/GUI id
 * that the regex happens not to cover today.
 */

import type { RefreshModelsContext } from "@earendil-works/pi-ai";
import { CATALOG_BY_ID } from "./catalog.ts";
import { unknownModelToModel, type StepFunModel } from "./models.ts";

/** `GET /models` body: {"object":"list","data":[{"id":…,…}]}. */
interface ModelsResponse {
  object?: string;
  data?: { id?: unknown }[];
}

/**
 * Non-chat modalities and experiment families that must never reach a coding
 * agent's picker. Applied to overlay candidates only; curated ids are always
 * allowed through by `isKnownId`.
 */
const EXCLUDED_RE =
  /(tts|asr|audio|speech|voice|music|search|embed|rerank|ocr|translate|transliter|diariz|gui|image-edit|image_gen)/i;

/**
 * Exact ids decided against for a reason no regex can express, plus the
 * documented retired list. Kept as a set so a refresh can never re-add them.
 */
export const SKIP_MODEL_IDS: ReadonlySet<string> = new Set(
  [
    // Model Lab experiment: free, concurrency 1, explicitly not guaranteed online.
    "step-gui",
    // Search sidecars, not chat models.
    "dr-search-api",
    "search-image",
    // Audio-family text models with no protocol metadata in the live listing.
    "step-audio-r1.1",
    "step-audio-r1.5",
    // Retired per platform.stepfun.com/docs/zh/guides/models/deprecations.md.
    "step-2x-large",
    "step-image-edit-2",
    "step-1x-edit",
    "step-1-8k",
    "step-1-32k",
    "step-2-mini",
    "step-1o-vision-32k",
    "step-2-16k",
    "step-3",
    "step-1x-medium",
  ].map((id) => id.toLowerCase()),
);

/** Alias-normalisation used by the known/excluded predicate. */
export function normalizeModelId(id: string): string {
  return id.trim().toLowerCase();
}

const REGISTERED: ReadonlySet<string> = new Set(
  [...CATALOG_BY_ID.keys()].map(normalizeModelId),
);

/**
 * True when an id has already been decided about — either registered (curated,
 * keeps its own metadata) or deliberately excluded (never overlaid). This is
 * the single predicate behind the "known" rule in SKILL.md Phase 2.
 */
export function isKnownId(id: string): boolean {
  const normalized = normalizeModelId(id);
  return (
    REGISTERED.has(normalized) ||
    SKIP_MODEL_IDS.has(normalized) ||
    // Retired family wildcard from the deprecations page: step-1v-*.
    normalized.startsWith("step-1v-") ||
    EXCLUDED_RE.test(normalized)
  );
}

/** Pull candidate chat ids out of a `/models` body. Pure and testable. */
export function parseModelIds(payload: unknown): string[] {
  if (typeof payload !== "object" || payload === null) return [];
  const data = (payload as ModelsResponse).data;
  if (!Array.isArray(data)) return [];
  const ids: string[] = [];
  for (const entry of data) {
    if (typeof entry !== "object" || entry === null) continue;
    const id = (entry as { id?: unknown }).id;
    if (typeof id !== "string") continue;
    const trimmed = id.trim();
    if (!trimmed) continue;
    if (isKnownId(trimmed)) continue;
    ids.push(trimmed);
  }
  return [...new Set(ids)];
}

/**
 * Overlay for discovered ids the catalog does not know. Known and excluded ids
 * are skipped so a plugin update to curated prices/caps wins without waiting
 * for a refresh. Unknown ids get family-guessed limits and zero cost.
 */
export function buildOverlay(
  ids: readonly string[],
  baseUrl: string,
): StepFunModel[] {
  return [...new Set(ids)]
    .filter((id) => !isKnownId(id))
    .map((id) => unknownModelToModel(id, baseUrl));
}

/**
 * Resolve the key for the listing call. Prefers pi's effective credential;
 * falls back to the environment so a refresh triggered before `/login` still
 * works. Both paths are trimmed.
 */
export function resolveDiscoveryKey(
  context: RefreshModelsContext,
  env: (name: string) => string | undefined = (name) => process.env[name],
): string | undefined {
  const credential = context.credential;
  if (credential?.type === "api_key" && typeof credential.key === "string") {
    const key = credential.key.trim();
    if (key) return key;
  }
  const fromEnv = env("STEPFUN_API_KEY")?.trim();
  return fromEnv || undefined;
}

/**
 * `fetchModels` implementation. Never throws: returning `[]` leaves the curated
 * baseline (and any previously persisted overlay) untouched, so an offline
 * start degrades to "static catalog" instead of "broken provider".
 */
export async function fetchStepFunModels(
  baseUrl: string,
  context: RefreshModelsContext,
  timeoutMs = 8_000,
): Promise<StepFunModel[]> {
  if (!context.allowNetwork || context.signal.aborted) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  context.signal.addEventListener("abort", onAbort, { once: true });

  try {
    const url = `${baseUrl.replace(/\/+$/, "")}/models`;
    const key = resolveDiscoveryKey(context);
    const headers: Record<string, string> = key ? { authorization: `Bearer ${key}` } : {};
    const response = await fetch(url, { headers, signal: controller.signal });
    if (!response.ok) return [];
    const ids = parseModelIds(await response.json());
    return buildOverlay(ids, baseUrl);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    context.signal.removeEventListener("abort", onAbort);
  }
}
