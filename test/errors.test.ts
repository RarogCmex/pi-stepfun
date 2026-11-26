import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import {
  isContextOverflow,
  isRetryableAssistantError,
  normalizeContext,
  type AssistantMessage,
  type Model,
} from "@earendil-works/pi-ai";
import { CATALOG_BY_ID } from "../catalog.ts";
import {
  clarifyAuthError,
  clarifyIdentityError,
  clarifyNoPlanError,
  clarifyQuotaError,
  clarifyStepFunError,
  classifyStepFunError,
  shouldClarify,
} from "../errors.ts";
import { DEFAULT_BASE_URL, DEFAULT_CNY_PER_USD, entryToModel } from "../models.ts";

const FIXTURES = JSON.parse(
  readFileSync(join(fileURLToPath(new URL(".", import.meta.url)), "fixtures", "errors.json"), "utf8"),
) as Record<string, { status: number; body: unknown }>;

const model = entryToModel(
  CATALOG_BY_ID.get("step-3.5-flash")!,
  DEFAULT_BASE_URL,
  DEFAULT_CNY_PER_USD,
) as Model<"openai-completions">;

const api = openAICompletionsApi();

/**
 * Drive pi's real adapter against a recorded response body and return the
 * errorMessage pi composes. This is how every string below is derived rather
 * than typed from memory (SKILL.md Phase 3: print what pi composes).
 */
async function compose(fixture: { status: number; body: unknown }): Promise<string> {
  const stream = api.streamSimple(
    model,
    normalizeContext({ messages: [{ role: "user", content: "x", timestamp: Date.now() }] }),
    {
      apiKey: "sk_test",
      fetch: (async () =>
        new Response(JSON.stringify(fixture.body), {
          status: fixture.status,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    },
  );
  for await (const event of stream) {
    if (event.type === "error") {
      const message = event.error as AssistantMessage;
      assert.equal(message.stopReason, "error");
      return message.errorMessage ?? "";
    }
  }
  throw new Error("adapter produced no error event");
}

function assistant(errorMessage: string) {
  return {
    role: "assistant" as const,
    stopReason: "error" as const,
    provider: "stepfun",
    errorMessage,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    content: [],
    timestamp: 0,
  } as any;
}

describe("composed error strings", () => {
  test("the recorded bodies flatten exactly as pi-ai formats them", async () => {
    assert.equal(
      await compose(FIXTURES.invalidApiKey),
      '401: {"message":"Incorrect API key provided","type":"invalid_api_key"}',
    );
    assert.equal(
      await compose(FIXTURES.quotaExceeded),
      '402: {"message":"You exceeded your current quota, please check your plan and billing details","type":"quota_exceeded"}',
    );
    assert.match(await compose(FIXTURES.noActivePlan), /^400: \{"message":"you have no active step plan subscription"/);
    assert.match(await compose(FIXTURES.realNameRequired), /^403: \{"message":"Identity verification is required/);
  });
});

describe("classification", () => {
  test("maps each measured envelope to its kind", async () => {
    assert.equal(classifyStepFunError(await compose(FIXTURES.quotaExceeded)), "quota");
    assert.equal(classifyStepFunError(await compose(FIXTURES.realNameRequired)), "identity");
    assert.equal(classifyStepFunError(await compose(FIXTURES.noActivePlan)), "no-plan");
    assert.equal(classifyStepFunError(await compose(FIXTURES.invalidApiKey)), "auth");
  });

  test("leaves unrelated gateway errors alone", async () => {
    for (const name of ["modelInvalid", "responsesNotEnabled", "maxTokensZero", "rateLimit"]) {
      assert.equal(classifyStepFunError(await compose(FIXTURES[name])), null, name);
      assert.equal(clarifyStepFunError(await compose(FIXTURES[name])), undefined, name);
    }
  });

  test("does not invent an overflow rewrite (no overflow body was measured)", async () => {
    // Honest boundary: the oversized-prompt probe was deliberately not run, so
    // there is no recorded wording to match. pi's built-in classifiers run
    // unchanged rather than a speculative pattern being added here.
    assert.equal(clarifyStepFunError("400: context length exceeded (262144 tokens)"), undefined);
    assert.equal(classifyStepFunError("400: prompt is too long"), null);
  });
});

describe("rewrites", () => {
  test("auth names the credential cause and keeps the original", async () => {
    const raw = await compose(FIXTURES.invalidApiKey);
    const out = clarifyAuthError(raw)!;
    assert.ok(out.includes("401"));
    assert.ok(out.includes("invalid_api_key"));
    assert.ok(out.includes("https://platform.stepfun.com/"));
    assert.ok(out.includes("/login stepfun"));
    assert.ok(out.includes("STEPFUN_API_KEY"));
    assert.ok(out.includes(raw), "original text must survive for debugging");
    // It must not tell the user to rotate when the real cause is billing.
    assert.match(out, /402/);
  });

  test("identity points at real-name verification and says the key was accepted", async () => {
    const raw = await compose(FIXTURES.realNameRequired);
    const out = clarifyIdentityError(raw)!;
    assert.ok(out.includes("403"));
    assert.ok(out.includes("real_name_required"));
    assert.ok(out.includes("https://account.stepfun.com/security?action=realname"));
    assert.ok(out.includes(raw));
  });

  test("quota explains both channels and that the key was accepted", async () => {
    const raw = await compose(FIXTURES.quotaExceeded);
    const out = clarifyQuotaError(raw)!;
    assert.ok(out.includes("402"));
    assert.ok(out.includes("quota_exceeded"));
    assert.ok(out.includes("cash balance"));
    assert.ok(out.includes("Credit"));
    assert.ok(out.includes("voucher"));
    assert.ok(out.includes("STEPFUN_CHANNEL"));
    assert.ok(out.includes(raw));
  });

  test("no-plan explains the channel switch", async () => {
    const raw = await compose(FIXTURES.noActivePlan);
    const out = clarifyNoPlanError(raw)!;
    assert.ok(out.includes("400"));
    assert.ok(out.includes("request_params_invalid"));
    assert.ok(out.includes("STEPFUN_CHANNEL=plan"));
    assert.ok(out.includes(raw));
  });

  test("the four cases are disjoint", async () => {
    const raws = await Promise.all(
      ["quotaExceeded", "realNameRequired", "noActivePlan", "invalidApiKey"].map((k) =>
        compose(FIXTURES[k]),
      ),
    );
    const [quota, identity, noPlan, auth] = raws;
    assert.equal(clarifyQuotaError(identity), undefined);
    assert.equal(clarifyQuotaError(noPlan), undefined);
    assert.equal(clarifyQuotaError(auth), undefined);
    assert.equal(clarifyIdentityError(quota), undefined);
    assert.equal(clarifyIdentityError(noPlan), undefined);
    assert.equal(clarifyIdentityError(auth), undefined);
    assert.equal(clarifyNoPlanError(quota), undefined);
    assert.equal(clarifyNoPlanError(identity), undefined);
    assert.equal(clarifyNoPlanError(auth), undefined);
    assert.equal(clarifyAuthError(quota), undefined);
    assert.equal(clarifyAuthError(identity), undefined);
    assert.equal(clarifyAuthError(noPlan), undefined);
  });
});

describe("negative safety against pi's real classifiers", () => {
  test("raw and rewritten forms are neither retryable nor compaction triggers", async () => {
    for (const name of ["quotaExceeded", "realNameRequired", "noActivePlan", "invalidApiKey"]) {
      const raw = await compose(FIXTURES[name]);
      assert.equal(isRetryableAssistantError(assistant(raw)), false, `${name} raw became retryable`);
      assert.equal(isContextOverflow(assistant(raw)), false, `${name} raw triggers compaction`);
      const rewritten = clarifyStepFunError(raw);
      assert.ok(rewritten, `${name} was not rewritten`);
      assert.equal(
        isRetryableAssistantError(assistant(rewritten!)),
        false,
        `${name} rewrite became retryable`,
      );
      assert.equal(
        isContextOverflow(assistant(rewritten!)),
        false,
        `${name} rewrite triggers compaction`,
      );
    }
  });

  test("an untouched rate limit stays retryable (control)", async () => {
    const raw = await compose(FIXTURES.rateLimit);
    assert.equal(clarifyStepFunError(raw), undefined);
    assert.equal(isRetryableAssistantError(assistant(raw)), true);
  });
});

describe("shouldClarify guards", () => {
  test("requires an error stop, this provider and a matched message", async () => {
    const raw = await compose(FIXTURES.invalidApiKey);
    assert.equal(shouldClarify(assistant(raw)), "auth");
    assert.equal(
      shouldClarify({ ...assistant(raw), provider: "openai" }),
      null,
      "other providers must be left alone",
    );
    assert.equal(shouldClarify({ ...assistant(raw), stopReason: "stop" }), null);
    assert.equal(shouldClarify({ ...assistant(raw), role: "user" }), null);
    assert.equal(shouldClarify({ ...assistant(raw), errorMessage: "unrelated" }), null);
  });
});
