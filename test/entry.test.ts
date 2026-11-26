/**
 * Fake-pi entry test: import the real extension default export with a stubbed
 * `ExtensionAPI`, assert the wiring (provider + exactly two hooks), then drive
 * the hooks with the message shapes pi passes them. The preload aliases
 * "@earendil-works/pi-ai" to the compat entrypoint so `index.ts` imports.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import stepfunExtension from "../index.ts";

type Handler = (event: any, context?: any) => any;

function fakePi(): { pi: ExtensionAPI; handlers: Map<string, Handler[]>; providers: any[] } {
  const handlers = new Map<string, Handler[]>();
  const providers: any[] = [];
  const pi = {
    on: (event: string, handler: Handler) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => {};
    },
    registerProvider: (provider: any) => {
      providers.push(provider);
    },
    registerCommand: () => {},
  } as unknown as ExtensionAPI;
  return { pi, handlers, providers };
}

function run(handlers: Map<string, Handler[]>, event: string, payload: any, context?: any): any {
  const list = handlers.get(event) ?? [];
  let result: any;
  for (const handler of list) result = handler(payload, context);
  return result;
}

const RAW: Record<string, string> = {
  auth: '401: {"message":"Incorrect API key provided","type":"invalid_api_key"}',
  identity:
    '403: {"message":"Identity verification is required to call this API. Complete identity verification at https://account.stepfun.com/security?action=realname, then retry your request.","type":"real_name_required"}',
  quota:
    '402: {"message":"You exceeded your current quota, please check your plan and billing details","type":"quota_exceeded"}',
  "no-plan":
    '400: {"message":"you have no active step plan subscription","type":"request_params_invalid"}',
};

function errorMessage(kind: keyof typeof RAW): string {
  return RAW[kind];
}

describe("extension wiring", () => {
  test("registers the stepfun provider and exactly two hooks", () => {
    const { pi, handlers, providers } = fakePi();
    stepfunExtension(pi);
    assert.equal(providers.length, 1);
    assert.equal(providers[0].id, "stepfun");
    assert.equal(providers[0].name, "StepFun");
    assert.equal(providers[0].getModels().length, 6);
    // Deliberately NO before_provider_request hook: every shape pi sends is
    // captured by test/wire-format.test.ts instead of being rewritten.
    assert.deepEqual([...handlers.keys()].sort(), ["message_end", "turn_end"]);
  });

  test("message_end clarifies each measured failure", () => {
    for (const kind of ["auth", "identity", "quota", "no-plan"] as const) {
      const { pi, handlers } = fakePi();
      stepfunExtension(pi);
      const result = run(handlers, "message_end", {
        message: { role: "assistant", stopReason: "error", provider: "stepfun", errorMessage: errorMessage(kind) },
      });
      assert.ok(result?.message?.errorMessage, kind);
      assert.match(result.message.errorMessage, /^stepfun: /, kind);
      assert.ok(
        result.message.errorMessage.includes(errorMessage(kind)),
        `${kind}: original text must survive`,
      );
    }
  });

  test("message_end leaves other providers and non-errors alone", () => {
    const { pi, handlers } = fakePi();
    stepfunExtension(pi);
    assert.equal(
      run(handlers, "message_end", {
        message: {
          role: "assistant",
          stopReason: "error",
          provider: "openai",
          errorMessage: RAW.auth,
        },
      }),
      undefined,
    );
    assert.equal(
      run(handlers, "message_end", {
        message: {
          role: "user",
          stopReason: "error",
          provider: "stepfun",
          errorMessage: RAW.auth,
        },
      }),
      undefined,
    );
    assert.equal(
      run(handlers, "message_end", {
        message: {
          role: "assistant",
          stopReason: "stop",
          provider: "stepfun",
          errorMessage: RAW.auth,
        },
      }),
      undefined,
    );
  });
});

describe("turn_end persistent help", () => {
  test("appends one deduped entry per kind in the TUI", () => {
    for (const kind of ["auth", "identity", "quota", "no-plan"] as const) {
      const { pi, handlers } = fakePi();
      stepfunExtension(pi);
      const message = {
        role: "assistant",
        stopReason: "error",
        provider: "stepfun",
        errorMessage: errorMessage(kind),
      };
      const result = run(handlers, "turn_end", { outcome: "error", message, entries: [] }, { hasUI: true });
      assert.equal(result.entries.length, 1, kind);
      assert.equal(result.entries[0].customType, `stepfun-${kind}-help`);
      assert.equal(result.entries[0].display, true);

      const deduped = run(
        handlers,
        "turn_end",
        { outcome: "error", message, entries: [{ customType: `stepfun-${kind}-help` }] },
        { hasUI: true },
      );
      assert.equal(deduped, undefined, `${kind} entry was not deduped`);
    }
  });

  test("stays silent in print mode so `pi -p` still prints the error", () => {
    const { pi, handlers } = fakePi();
    stepfunExtension(pi);
    const result = run(
      handlers,
      "turn_end",
      {
        outcome: "error",
        message: {
          role: "assistant",
          stopReason: "error",
          provider: "stepfun",
          errorMessage: RAW.auth,
        },
        entries: [],
      },
      { hasUI: false },
    );
    assert.equal(result, undefined);
  });

  test("stays silent for successful turns and unmatched errors", () => {
    const { pi, handlers } = fakePi();
    stepfunExtension(pi);
    assert.equal(
      run(
        handlers,
        "turn_end",
        {
          outcome: "completed",
          message: { role: "assistant", stopReason: "stop", provider: "stepfun" },
          entries: [],
        },
        { hasUI: true },
      ),
      undefined,
    );
    assert.equal(
      run(
        handlers,
        "turn_end",
        {
          outcome: "error",
          message: {
            role: "assistant",
            stopReason: "error",
            provider: "stepfun",
            errorMessage: '500: {"message":"internal","type":"server_error"}',
          },
          entries: [],
        },
        { hasUI: true },
      ),
      undefined,
    );
  });
});
