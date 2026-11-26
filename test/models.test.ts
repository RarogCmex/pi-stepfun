import assert from "node:assert/strict";
import test, { describe } from "node:test";
import {
  clampThinkingLevel,
  getSupportedThinkingLevels,
  type ModelThinkingLevel,
} from "@earendil-works/pi-ai";
import { CATALOG, CATALOG_BY_ID } from "../catalog.ts";
import {
  buildModels,
  CHAT_COMPAT,
  cnyPerUsd,
  cnyToUsd,
  DEFAULT_BASE_URL,
  DEFAULT_CNY_PER_USD,
  entryToModel,
  guessContextWindow,
  guessInput,
  PLAN_BASE_URL,
  PROVIDER_ID,
  resolveBaseUrl,
  resolveChannel,
  UNMEASURED_MAX_TOKENS,
  unknownModelToModel,
} from "../models.ts";

describe("channel and endpoint resolution", () => {
  test("defaults to pay-as-you-go /v1", () => {
    assert.equal(resolveChannel(() => undefined), "pay");
    assert.equal(resolveBaseUrl(() => undefined), DEFAULT_BASE_URL);
    assert.equal(DEFAULT_BASE_URL, "https://api.stepfun.com/v1");
  });

  test("STEPFUN_CHANNEL=plan selects the Step Plan base", () => {
    const env = (name: string) =>
      name === "STEPFUN_CHANNEL" ? " plan " : undefined;
    assert.equal(resolveChannel(env), "plan");
    assert.equal(resolveBaseUrl(env), PLAN_BASE_URL);
    assert.equal(PLAN_BASE_URL, "https://api.stepfun.com/step_plan/v1");
  });

  test("an unrecognised channel value fails open to pay", () => {
    for (const value of ["", "   ", "PAY-AS-YOU-GO", "0", "plans"]) {
      assert.equal(resolveChannel(() => value), "pay", JSON.stringify(value));
    }
    assert.equal(resolveChannel(() => "PAY"), "pay");
  });

  test("STEPFUN_BASE_URL wins over the channel, trimmed, trailing slashes removed", () => {
    assert.equal(
      resolveBaseUrl((name) => (name === "STEPFUN_BASE_URL" ? "  https://proxy.example/sf/v1///  " : undefined)),
      "https://proxy.example/sf/v1",
    );
    // The override is a request, not a hint: it applies on the plan channel too.
    assert.equal(
      resolveBaseUrl(
        (name) =>
          ({
            STEPFUN_BASE_URL: "https://mirror.example/v1",
            STEPFUN_CHANNEL: "plan",
          })[name],
      ),
      "https://mirror.example/v1",
    );
    // A blank override is ignored rather than producing a broken base URL.
    assert.equal(resolveBaseUrl(() => "   "), DEFAULT_BASE_URL);
  });
});

describe("currency conversion", () => {
  test("uses the dated house rate by default and converts at 6-decimal precision", () => {
    assert.equal(DEFAULT_CNY_PER_USD, 6.7252);
    assert.equal(cnyToUsd(7, DEFAULT_CNY_PER_USD), 1.040861);
    assert.equal(cnyToUsd(20, DEFAULT_CNY_PER_USD), 2.973889);
    assert.equal(cnyToUsd(0.7, DEFAULT_CNY_PER_USD), 0.104086);
    assert.equal(cnyToUsd(0, DEFAULT_CNY_PER_USD), 0);
    assert.equal(cnyToUsd(DEFAULT_CNY_PER_USD, DEFAULT_CNY_PER_USD), 1);
  });

  test("the FX rate is overridable through the environment", () => {
    assert.equal(cnyPerUsd(() => "7.2"), 7.2);
    assert.equal(cnyPerUsd(() => " 6.9 "), 6.9);
    assert.equal(cnyPerUsd(() => "0"), DEFAULT_CNY_PER_USD);
    assert.equal(cnyPerUsd(() => "-1"), DEFAULT_CNY_PER_USD);
    assert.equal(cnyPerUsd(() => "nope"), DEFAULT_CNY_PER_USD);
    assert.equal(cnyPerUsd(() => undefined), DEFAULT_CNY_PER_USD);
  });
});

describe("catalog → Model", () => {
  const rate = DEFAULT_CNY_PER_USD;

  test("registers every catalog row on the completions surface", () => {
    for (const model of buildModels(DEFAULT_BASE_URL, rate)) {
      assert.equal(model.provider, PROVIDER_ID);
      assert.equal(model.api, "openai-completions");
      assert.equal(model.baseUrl, DEFAULT_BASE_URL);
      assert.equal(model.id.includes("/"), false, "ids stay bare — pi prefixes the provider");
    }
  });

  test("converts the CNY prices to USD per million", () => {
    const model = entryToModel(CATALOG_BY_ID.get("step-5-preview")!, DEFAULT_BASE_URL, rate);
    assert.deepEqual(model.cost, {
      input: 1.040861,
      output: 2.973889,
      cacheRead: 0.104086,
      cacheWrite: 0,
    });
  });

  test("pins the request-shape compat flags", () => {
    const model = entryToModel(CATALOG_BY_ID.get("step-3.5-flash")!, DEFAULT_BASE_URL, rate);
    assert.equal(model.compat?.maxTokensField, "max_tokens");
    assert.equal(model.compat?.thinkingFormat, "openai");
    assert.equal(model.compat?.supportsReasoningEffort, true);
    assert.equal(model.compat?.supportsDeveloperRole, false);
    assert.equal(model.compat?.supportsStore, false);
    assert.equal(model.compat?.supportsLongCacheRetention, false);
    assert.equal(model.compat?.supportsStrictMode, false);
    assert.equal(model.compat?.supportsUsageInStreaming, true);
    assert.equal(model.compat?.supportsFinishReason, true);
    // No row may drift from the shared table.
    for (const entry of CATALOG) {
      assert.deepEqual(entryToModel(entry, DEFAULT_BASE_URL, rate).compat, { ...CHAT_COMPAT });
    }
  });

  test("maps reasoning levels onto low/medium/high and hides off", () => {
    const model = entryToModel(CATALOG_BY_ID.get("step-3.5-flash")!, DEFAULT_BASE_URL, rate);
    assert.equal(model.reasoning, true);
    assert.ok(model.thinkingLevelMap, "a reasoning model must carry its map");
    assert.deepEqual(getSupportedThinkingLevels(model), ["minimal", "low", "medium", "high"]);
    const clamp = (level: ModelThinkingLevel) => clampThinkingLevel(model, level);
    // off is hidden, so pi clamps upward to the lowest supported level.
    assert.equal(clamp("off"), "minimal");
    assert.equal(clamp("minimal"), "minimal");
    assert.equal(clamp("low"), "low");
    assert.equal(clamp("medium"), "medium");
    assert.equal(clamp("high"), "high");
    assert.equal(clamp("xhigh"), "high");
    assert.equal(clamp("max"), "high");
  });

  test("a non-reasoning model gets no thinking map at all", () => {
    const vision = entryToModel(CATALOG_BY_ID.get("step-1o-turbo-vision")!, DEFAULT_BASE_URL, rate);
    assert.equal(vision.reasoning, false);
    assert.equal("thinkingLevelMap" in vision, false);
    assert.deepEqual(getSupportedThinkingLevels(vision), ["off"]);

    const router = entryToModel(CATALOG_BY_ID.get("step-router-v1")!, DEFAULT_BASE_URL, rate);
    assert.equal(router.reasoning, false);
    assert.equal("thinkingLevelMap" in router, false);
  });

  test("propagates the curated window, cap and modalities", () => {
    const model = entryToModel(CATALOG_BY_ID.get("step-5-preview")!, DEFAULT_BASE_URL, rate);
    assert.equal(model.contextWindow, 1_024_000);
    assert.equal(model.maxTokens, UNMEASURED_MAX_TOKENS);
    assert.deepEqual(model.input, ["text", "image"]);
  });
});

describe("unknown ids from discovery", () => {
  test("inherit the nearest verified family's window and modalities, never a price", () => {
    const next = unknownModelToModel("step-3.9-flash", DEFAULT_BASE_URL);
    assert.equal(next.contextWindow, 262_144);
    // Conservative: an unmeasured id never advertises image input.
    assert.deepEqual(next.input, ["text"]);
    assert.equal(next.reasoning, false, "unmeasured effort support gets no control");
    assert.equal("thinkingLevelMap" in next, false);
    assert.deepEqual(next.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    assert.equal(next.maxTokens, UNMEASURED_MAX_TOKENS);

    assert.equal(guessContextWindow("step-5.1-mini"), 1_024_000);
    assert.deepEqual(guessInput("step-3.7-pro"), ["text", "image"]);
    assert.equal(guessContextWindow("step-1o-turbo-vision-2"), 32_000);
    assert.deepEqual(guessInput("step-1o-turbo-vision-2"), ["text", "image"]);
  });

  test("fall back conservatively for an unrecognised family", () => {
    const model = unknownModelToModel("mystery-model", DEFAULT_BASE_URL);
    assert.equal(model.contextWindow, 32_768);
    assert.deepEqual(model.input, ["text"]);
    assert.equal(model.cost.input, 0);
    assert.equal(model.reasoning, false);
  });
});
