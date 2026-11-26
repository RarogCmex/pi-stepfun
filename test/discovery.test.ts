import assert from "node:assert/strict";
import test, { describe, afterEach } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RefreshModelsContext } from "@earendil-works/pi-ai";
import { CATALOG_BY_ID } from "../catalog.ts";
import {
  buildOverlay,
  fetchStepFunModels,
  isKnownId,
  normalizeModelId,
  parseModelIds,
  resolveDiscoveryKey,
  SKIP_MODEL_IDS,
} from "../discovery.ts";
import { DEFAULT_BASE_URL, UNMEASURED_MAX_TOKENS } from "../models.ts";

/** The exact recorded GET /v1/models body (live 2026-11-26, key f75b8966adea). */
const RECORDED_LISTING = JSON.parse(
  readFileSync(join(fileURLToPath(new URL(".", import.meta.url)), "fixtures", "models.v1.json"), "utf8"),
) as unknown;

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

function makeContext(overrides: Partial<RefreshModelsContext> = {}): RefreshModelsContext {
  return {
    allowNetwork: true,
    signal: new AbortController().signal,
    publish: async () => true,
    ...overrides,
  } as RefreshModelsContext;
}

describe("parseModelIds against the recorded listing", () => {
  test("adds no overlay for the live /v1 listing — every row is decided", () => {
    // All 38 rows are either the six curated ids or deliberately excluded
    // (audio/TTS/ASR/search/GUI/retired), so a refresh cannot invent a catalog.
    assert.deepEqual(parseModelIds(RECORDED_LISTING), []);
  });

  test("lets a genuinely new chat id through", () => {
    assert.deepEqual(parseModelIds({ data: [{ id: "step-3.9-flash" }] }), ["step-3.9-flash"]);
  });

  test("dedupes, trims and survives malformed payloads", () => {
    assert.deepEqual(parseModelIds({ data: [{ id: " new-model " }, { id: "new-model" }] }), [
      "new-model",
    ]);
    assert.deepEqual(parseModelIds(null), []);
    assert.deepEqual(parseModelIds({}), []);
    assert.deepEqual(parseModelIds({ data: "nope" }), []);
    assert.deepEqual(parseModelIds({ data: [null, 1, {}, { id: "" }, { id: 42 }] }), []);
  });
});

describe("the known/excluded predicate", () => {
  test("registered ids are known under alias-normalisation", () => {
    for (const id of CATALOG_BY_ID.keys()) {
      assert.equal(isKnownId(id), true, id);
      assert.equal(isKnownId(` ${id.toUpperCase()} `), true, `${id} upper-case`);
    }
    assert.equal(normalizeModelId("  STEP-3.5-Flash "), "step-3.5-flash");
  });

  test("deliberately excluded ids stay excluded even if unseen", () => {
    for (const id of [
      "step-gui",
      "dr-search-api",
      "search-image",
      "step-tts-mini",
      "step-asr",
      "step-audio-2-think",
      "stepaudio-3-music",
      "step-1-8k",
      "step-1v-ultra",
      "step-2x-large",
      "step-1x-medium",
    ]) {
      assert.equal(isKnownId(id), true, id);
      assert.deepEqual(parseModelIds({ data: [{ id }] }), [], id);
    }
    assert.ok(SKIP_MODEL_IDS.has("step-gui"));
  });

  test("an undecided id is not known", () => {
    assert.equal(isKnownId("step-3.9-flash"), false);
    assert.equal(isKnownId("some-future-model"), false);
  });
});

describe("buildOverlay", () => {
  test("keeps known ids out so curated prices/caps win", () => {
    assert.deepEqual(
      buildOverlay([...CATALOG_BY_ID.keys()], DEFAULT_BASE_URL),
      [],
    );
  });

  test("adds unknown ids with family-guessed limits and zero cost", () => {
    const overlay = buildOverlay(["step-3.9-flash"], DEFAULT_BASE_URL);
    assert.equal(overlay.length, 1);
    assert.equal(overlay[0].id, "step-3.9-flash");
    assert.equal(overlay[0].contextWindow, 262_144);
    assert.equal(overlay[0].maxTokens, UNMEASURED_MAX_TOKENS);
    assert.deepEqual(overlay[0].cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    assert.equal(CATALOG_BY_ID.has("step-3.9-flash"), false);
  });
});

describe("resolveDiscoveryKey", () => {
  test("prefers pi's effective credential and trims it", () => {
    const key = resolveDiscoveryKey(
      makeContext({ credential: { type: "api_key", key: "  sk_from_credential \n" } }),
      () => "sk_from_env",
    );
    assert.equal(key, "sk_from_credential");
  });

  test("falls back to STEPFUN_API_KEY when the context carries none", () => {
    assert.equal(resolveDiscoveryKey(makeContext(), () => "  sk_from_env\n"), "sk_from_env");
    assert.equal(resolveDiscoveryKey(makeContext(), () => "   "), undefined);
    assert.equal(resolveDiscoveryKey(makeContext(), () => undefined), undefined);
  });
});

describe("fetchStepFunModels", () => {
  test("returns an overlay from a live listing and sends the resolved key", async () => {
    let seenUrl = "";
    let seenAuth: string | undefined;
    globalThis.fetch = (async (input: any, init: any) => {
      seenUrl = String(input);
      seenAuth = init?.headers?.authorization;
      return new Response(JSON.stringify({ data: [{ id: "step-3.9-flash" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const models = await fetchStepFunModels(
      DEFAULT_BASE_URL,
      makeContext({ credential: { type: "api_key", key: "sk_live" } }),
    );
    assert.equal(seenUrl, "https://api.stepfun.com/v1/models");
    assert.equal(seenAuth, "Bearer sk_live");
    assert.deepEqual(models.map((m) => m.id), ["step-3.9-flash"]);
  });

  test("never throws — a failed listing degrades to the curated baseline", async () => {
    globalThis.fetch = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
    assert.deepEqual(await fetchStepFunModels(DEFAULT_BASE_URL, makeContext()), []);

    globalThis.fetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    assert.deepEqual(await fetchStepFunModels(DEFAULT_BASE_URL, makeContext()), []);
  });

  test("is inert when network access is disallowed or the signal is aborted", async () => {
    globalThis.fetch = (async () => {
      throw new Error("must not be called");
    }) as unknown as typeof fetch;
    assert.deepEqual(await fetchStepFunModels(DEFAULT_BASE_URL, makeContext({ allowNetwork: false })), []);
    const aborted = new AbortController();
    aborted.abort();
    assert.deepEqual(
      await fetchStepFunModels(DEFAULT_BASE_URL, makeContext({ signal: aborted.signal })),
      [],
    );
  });
});
