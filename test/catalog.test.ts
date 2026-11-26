import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { CATALOG, CATALOG_BY_ID, STEPFUN_EFFORT } from "../catalog.ts";

const EXPECTED_IDS = [
  "step-5-preview",
  "step-3.7-flash",
  "step-3.5-flash",
  "step-3.5-flash-2603",
  "step-1o-turbo-vision",
  "step-router-v1",
] as const;

describe("catalog invariants", () => {
  test("registers exactly the six measured chat models", () => {
    assert.deepEqual(
      CATALOG.map((entry) => entry.id),
      [...EXPECTED_IDS],
    );
    assert.equal(CATALOG_BY_ID.size, CATALOG.length, "duplicate model id");
  });

  test("context windows are the live-listing values (2026-11-26)", () => {
    assert.equal(CATALOG_BY_ID.get("step-5-preview")!.contextWindow, 1_024_000);
    assert.equal(CATALOG_BY_ID.get("step-3.7-flash")!.contextWindow, 262_144);
    assert.equal(CATALOG_BY_ID.get("step-3.5-flash")!.contextWindow, 262_144);
    assert.equal(CATALOG_BY_ID.get("step-3.5-flash-2603")!.contextWindow, 262_144);
    assert.equal(CATALOG_BY_ID.get("step-1o-turbo-vision")!.contextWindow, 32_000);
    assert.equal(CATALOG_BY_ID.get("step-router-v1")!.contextWindow, 262_144);
  });

  test("output caps are positive, ordered and never exceed the window", () => {
    for (const entry of CATALOG) {
      assert.ok(entry.contextWindow > 0, `${entry.id} contextWindow`);
      assert.ok(entry.maxTokens > 0, `${entry.id} maxTokens`);
      assert.ok(
        entry.maxTokens <= entry.contextWindow,
        `${entry.id}: maxTokens ${entry.maxTokens} > contextWindow ${entry.contextWindow}`,
      );
      assert.ok(entry.name.length > 0, `${entry.id} has no display name`);
      assert.ok(entry.input.includes("text"), `${entry.id} must accept text`);
    }
  });

  test("prices are CNY/1M, positive except the deliberately unpriced router", () => {
    for (const entry of CATALOG) {
      const { input, output, cacheRead } = entry.cny;
      if (entry.id === "step-router-v1") {
        assert.deepEqual({ input, output, cacheRead }, { input: 0, output: 0, cacheRead: 0 });
        assert.match(entry.priceNote ?? "", /unpriced/i);
        continue;
      }
      assert.ok(input > 0, `${entry.id} input price`);
      assert.ok(output > 0, `${entry.id} output price`);
      assert.ok(cacheRead > 0, `${entry.id} cache-read price`);
      assert.ok(cacheRead <= input, `${entry.id}: cache read costs more than fresh input`);
    }
  });

  test("documents the published CNY rates", () => {
    assert.deepEqual(CATALOG_BY_ID.get("step-5-preview")!.cny, {
      input: 7,
      output: 20,
      cacheRead: 0.7,
    });
    assert.deepEqual(CATALOG_BY_ID.get("step-3.7-flash")!.cny, {
      input: 1.35,
      output: 8.1,
      cacheRead: 0.27,
    });
    assert.deepEqual(CATALOG_BY_ID.get("step-3.5-flash")!.cny, {
      input: 0.7,
      output: 2.1,
      cacheRead: 0.14,
    });
    assert.deepEqual(CATALOG_BY_ID.get("step-1o-turbo-vision")!.cny, {
      input: 2.5,
      output: 8,
      cacheRead: 0.5,
    });
  });

  test("the effort map only sends gateway-legal values and hides unimplemented levels", () => {
    const legal = new Set(["low", "medium", "high"]);
    for (const [level, value] of Object.entries(STEPFUN_EFFORT)) {
      if (value === null) continue;
      assert.ok(legal.has(value as string), `level ${level} maps to illegal effort ${value}`);
    }
    // Measured 2026-11-26: every bounded request returned reasoning even with no
    // effort sent, and there is no documented `off`. Hiding these levels is what
    // stops pi from offering or leaking them.
    assert.equal(STEPFUN_EFFORT.off, null);
    assert.equal(STEPFUN_EFFORT.xhigh, null);
    assert.equal(STEPFUN_EFFORT.max, null);
  });

  test("only the three reasoning models declare an effort control", () => {
    const reasoning = CATALOG.filter((entry) => entry.thinking.kind === "effort").map(
      (entry) => entry.id,
    );
    assert.deepEqual(reasoning, [
      "step-5-preview",
      "step-3.7-flash",
      "step-3.5-flash",
      "step-3.5-flash-2603",
    ]);
    // enable_reason:false / no support list in the live listing.
    assert.equal(CATALOG_BY_ID.get("step-1o-turbo-vision")!.thinking.kind, "none");
    assert.equal(CATALOG_BY_ID.get("step-router-v1")!.thinking.kind, "none");
  });

  test("no audio / speech / search / GUI / retired id leaked into the baseline", () => {
    const banned = /(tts|asr|audio|speech|voice|music|search|embed|rerank|ocr|gui|image-edit)/i;
    for (const entry of CATALOG) {
      assert.equal(banned.test(entry.id), false, `${entry.id} should not be registered`);
    }
    for (const retired of [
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
    ]) {
      assert.equal(CATALOG_BY_ID.has(retired), false, `${retired} is retired`);
    }
  });

  test("vision input is advertised where the live listing says so", () => {
    assert.deepEqual(CATALOG_BY_ID.get("step-5-preview")!.input, ["text", "image"]);
    assert.deepEqual(CATALOG_BY_ID.get("step-3.7-flash")!.input, ["text", "image"]);
    assert.deepEqual(CATALOG_BY_ID.get("step-1o-turbo-vision")!.input, ["text", "image"]);
    assert.deepEqual(CATALOG_BY_ID.get("step-3.5-flash")!.input, ["text"]);
  });
});
