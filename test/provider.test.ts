import assert from "node:assert/strict";
import test, { describe } from "node:test";
import type {
  AuthContext,
  ProviderAuthInteraction,
  ProviderStreams,
} from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai";
import { CATALOG_BY_ID } from "../catalog.ts";
import {
  API_KEYS_URL,
  DEFAULT_BASE_URL,
  PLAN_BASE_URL,
  PROVIDER_ID,
  UNMEASURED_MAX_TOKENS,
} from "../models.ts";
import {
  API_KEY_AUTH_NAME,
  API_KEY_ENV_VAR,
  buildStepFunProvider,
  stepFunApiKeyAuth,
} from "../provider.ts";

const unused: ProviderStreams = {
  stream: () => {
    throw new Error("not used");
  },
  streamSimple: () => {
    throw new Error("not used");
  },
};

function authContext(env: Record<string, string>): AuthContext {
  return {
    env: async (name: string) => env[name],
    fileExists: async () => false,
  };
}

function interaction(entered: string): ProviderAuthInteraction & {
  notifications: { message: string; links?: readonly { url: string; label?: string }[] }[];
} {
  const notifications: { message: string; links?: readonly { url: string; label?: string }[] }[] = [];
  return {
    signal: new AbortController().signal,
    notifications,
    notify: (event) => {
      if (event.type === "info") notifications.push({ message: event.message, links: event.links });
    },
    prompt: async () => entered,
  };
}

describe("api key auth", () => {
  const auth = stepFunApiKeyAuth();

  test("is named for the /login list", () => {
    assert.equal(auth.name, API_KEY_AUTH_NAME);
  });

  test("login points at the console before prompting", async () => {
    const ui = interaction("sk_stepfun_test");
    const credential = await auth.login!(ui);
    assert.deepEqual(credential, { type: "api_key", key: "sk_stepfun_test" });
    assert.equal(ui.notifications.length, 1);
    assert.deepEqual(ui.notifications[0].links, [
      { url: API_KEYS_URL, label: "StepFun console" },
    ]);
  });

  test("login trims whitespace from a pasted key", async () => {
    const credential = await auth.login!(interaction("  sk_stepfun_test\n"));
    assert.equal(credential.key, "sk_stepfun_test");
  });

  test("login refuses an empty key", async () => {
    await assert.rejects(() => auth.login!(interaction("   \n")), /No API key entered/);
  });

  test("resolve prefers the stored credential and trims it", async () => {
    const result = await auth.resolve({
      ctx: authContext({ [API_KEY_ENV_VAR]: "sk_from_env" }),
      credential: { type: "api_key", key: "  sk_stored \n" },
      signal: new AbortController().signal,
    });
    assert.equal(result?.auth.apiKey, "sk_stored");
  });

  test("resolve falls back to the environment variable and names it", async () => {
    const result = await auth.resolve({
      ctx: authContext({ [API_KEY_ENV_VAR]: "  sk_from_env\n" }),
      signal: new AbortController().signal,
    });
    assert.equal(result?.auth.apiKey, "sk_from_env");
    assert.equal(result?.source, API_KEY_ENV_VAR);
  });

  test("resolve reports unconfigured when neither source has a key", async () => {
    assert.equal(
      await auth.resolve({ ctx: authContext({}), signal: new AbortController().signal }),
      undefined,
    );
    assert.equal(
      await auth.resolve({
        ctx: authContext({}),
        credential: { type: "api_key", key: "   " },
        signal: new AbortController().signal,
      }),
      undefined,
    );
  });
});

describe("buildStepFunProvider", () => {
  test("registers under the expected identity with api-key auth", () => {
    const provider = buildStepFunProvider(unused);
    assert.equal(provider.id, PROVIDER_ID);
    assert.equal(provider.name, "StepFun");
    assert.equal(provider.baseUrl, DEFAULT_BASE_URL);
    assert.ok(provider.auth.apiKey, "api-key auth must be present");
    assert.equal(provider.auth.oauth, undefined);
    assert.equal(typeof provider.auth.apiKey!.login, "function");
    assert.equal(typeof provider.auth.apiKey!.resolve, "function");
  });

  test("serves the curated catalog synchronously on completions only", () => {
    const provider = buildStepFunProvider(unused);
    const models = provider.getModels();
    assert.equal(models.length, CATALOG_BY_ID.size);
    for (const model of models) {
      assert.equal(model.provider, PROVIDER_ID);
      assert.equal(model.api, "openai-completions");
      assert.equal(model.baseUrl, DEFAULT_BASE_URL);
    }
  });

  test("propagates a custom base URL to every model", () => {
    const provider = buildStepFunProvider(unused, PLAN_BASE_URL);
    assert.equal(provider.baseUrl, PLAN_BASE_URL);
    for (const model of provider.getModels()) {
      assert.equal(model.baseUrl, PLAN_BASE_URL);
    }
  });

  test("opts into dynamic refresh so new ids appear", () => {
    assert.equal(typeof buildStepFunProvider(unused).refreshModels, "function");
  });

  test("sends chat models through the injected completions adapter", () => {
    let calls = 0;
    const counting: ProviderStreams = {
      stream: () => {
        calls++;
        throw new Error("completions");
      },
      streamSimple: unused.streamSimple,
    };
    const provider = buildStepFunProvider(counting);
    const model = provider.getModels()[0];
    assert.equal(model.maxTokens, UNMEASURED_MAX_TOKENS);
    assert.throws(() => provider.stream(model, normalizeContext({ messages: [] })), /completions/);
    assert.equal(calls, 1);
  });
});
