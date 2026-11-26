/**
 * Wire-format tests.
 *
 * These drive pi's real `openai-completions` adapter — the same
 * `openAICompletionsApi()` `index.ts` registers — and capture the request body
 * through `onPayload`, with a stub `fetch` that throws so nothing reaches the
 * network. This is the test that catches a compat-flag lie: every flag in
 * `models.ts` exists to change these bytes, and a wrong guess fails only at
 * runtime against a paid API.
 *
 * No payload rewrite is applied, because the plugin registers no
 * `before_provider_request` hook. The captures below therefore document the
 * exact bytes pi sends. One seam is deliberately flagged rather than papered
 * over: pi sends agent user turns as a text-only `content` parts array, and
 * whether StepFun accepts that shape was not live-verified (it needs one
 * bounded generation). See README § Surfaces / § What is verified live.
 */

import assert from "node:assert/strict";
import test, { describe, afterEach } from "node:test";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type {
  AssistantMessage,
  Context,
  Model,
  ThinkingLevel,
  Tool,
  ToolResultMessage,
  TranscriptContext,
  Usage,
} from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai";
// pi 1.5.0+: TypeBox is not re-exported by pi-ai; the builder comes from the
// host's bundled copy, linked by scripts/link-pi.mjs.
import { Type } from "typebox";
import { CATALOG_BY_ID, STEPFUN_EFFORT } from "../catalog.ts";
import { DEFAULT_BASE_URL, DEFAULT_CNY_PER_USD, entryToModel } from "../models.ts";

const api = openAICompletionsApi();

const weatherTool: Tool = {
  name: "get_weather",
  description: "Look up the weather for a city.",
  parameters: Type.Object({ city: Type.String({ description: "City name" }) }),
};

function model(id: string): Model<"openai-completions"> {
  const entry = CATALOG_BY_ID.get(id);
  assert.ok(entry, `${id} missing from catalog`);
  return entryToModel(entry, DEFAULT_BASE_URL, DEFAULT_CNY_PER_USD) as Model<"openai-completions">;
}

function context(overrides: Partial<Context> = {}): TranscriptContext {
  return normalizeContext({
    systemPrompt: "You are pi, a coding agent.",
    messages: [{ role: "user", content: "Say hi.", timestamp: Date.now() }],
    ...overrides,
  });
}

let requestedUrl: string | undefined;

afterEach(() => {
  requestedUrl = undefined;
});

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** A transcript ending in a tool result: system + user + assistant(toolCall) + tool + user. */
function toolTranscript(toolResultText: string, tools: Tool[]): TranscriptContext {
  const assistant: AssistantMessage = {
    role: "assistant",
    content: [
      { type: "toolCall", id: "call_1", name: "get_weather", arguments: { city: "Paris" } },
    ],
    api: "openai-completions",
    provider: "stepfun",
    model: "step-3.5-flash",
    usage: ZERO_USAGE,
    stopReason: "toolUse",
    timestamp: Date.now(),
  };
  const toolResult: ToolResultMessage = {
    role: "toolResult",
    toolCallId: "call_1",
    toolName: "get_weather",
    content: [{ type: "text", text: toolResultText }],
    isError: false,
    timestamp: Date.now(),
  };
  return normalizeContext({
    systemPrompt: "You are pi, a coding agent.",
    tools,
    messages: [
      { role: "user", content: "Weather in Paris?", timestamp: Date.now() },
      assistant,
      toolResult,
      { role: "user", content: "Continue.", timestamp: Date.now() },
    ],
  });
}

/**
 * Run a stream to its (expected) failure and return the body it would have
 * sent. JSON round-tripped on purpose: pi assigns several fields the literal
 * value `undefined`, so a `key in body` check would lie about the wire bytes.
 */
async function capture(
  target: Model<"openai-completions">,
  options: {
    reasoning?: ThinkingLevel;
    maxTokens?: number;
    tools?: Tool[];
    userContent?: unknown;
    toolResultText?: string;
  } = {},
): Promise<Record<string, any>> {
  let payload: Record<string, any> | undefined;
  const blocked = new Error("network blocked by test");

  const transcript =
    options.toolResultText !== undefined
      ? toolTranscript(options.toolResultText, options.tools ?? [weatherTool])
      : options.userContent !== undefined
        ? normalizeContext({
            systemPrompt: "You are pi, a coding agent.",
            messages: [{ role: "user", content: options.userContent as any, timestamp: Date.now() }],
            tools: options.tools,
          })
        : context({ tools: options.tools });

  const stream = api.streamSimple(target, transcript, {
    apiKey: "sk_test",
    reasoning: options.reasoning,
    maxTokens: options.maxTokens ?? 2048,
    onPayload: (body) => {
      payload = body as Record<string, any>;
    },
    fetch: ((url: any) => {
      requestedUrl = String(url);
      throw blocked;
    }) as unknown as typeof fetch,
  });

  for await (const event of stream) {
    if (event.type === "error" || event.type === "done") break;
  }

  assert.ok(payload, "adapter never built a request payload");
  return JSON.parse(JSON.stringify(payload));
}

describe("request shape common to every StepFun model", () => {
  test("posts to the /v1 chat completions endpoint", async () => {
    await capture(model("step-3.5-flash"));
    assert.equal(requestedUrl, "https://api.stepfun.com/v1/chat/completions");
  });

  test("uses max_tokens, not max_completion_tokens", async () => {
    const body = await capture(model("step-3.5-flash"), { maxTokens: 4096 });
    assert.equal(body.max_tokens, 4096);
    assert.equal("max_completion_tokens" in body, false);
  });

  test("never sends fields pi invented for an unrecognised host", async () => {
    const body = await capture(model("step-3.5-flash"), { tools: [weatherTool] });
    for (const field of ["store", "prompt_cache_retention", "prompt_cache_key", "priority"]) {
      assert.equal(field in body, false, `${field} should not be sent`);
    }
  });

  test("asks for streaming usage so token accounting works", async () => {
    const body = await capture(model("step-3.5-flash"));
    assert.equal(body.stream, true);
    assert.deepEqual(body.stream_options, { include_usage: true });
  });

  test("uses the system role, not developer", async () => {
    const body = await capture(model("step-3.5-flash"));
    assert.equal(body.messages[0].role, "system");
    assert.equal(body.messages[0].content, "You are pi, a coding agent.");
    assert.equal(body.messages.some((m: any) => m.role === "developer"), false);
  });

  test("sends plain function tools without the strict flag", async () => {
    const body = await capture(model("step-3.5-flash"), { tools: [weatherTool] });
    assert.equal(body.tools.length, 1);
    const fn = body.tools[0].function;
    assert.equal(fn.name, "get_weather");
    assert.deepEqual(fn.parameters.properties.city, { type: "string", description: "City name" });
    assert.equal("strict" in fn, false, "strict JSON-schema tools are not documented");
  });
});

describe("the user-content shape pi actually sends", () => {
  test("a text-only parts array is forwarded unchanged (no payload hook)", async () => {
    // pi's agent sends user turns as [{type:"text",text:"…"}]. Measured
    // 2026-11-26 on the chat API via the documented-free step-gui Model Lab id:
    // the same shape answered HTTP 200 with normal usage (build-ledger.json).
    // Acceptance on the paid catalog models themselves was not re-proved (it
    // needs a generation), but no rewrite is justified by the evidence.
    const body = await capture(model("step-3.5-flash"), {
      userContent: [{ type: "text", text: "Say hi." }],
    });
    const user = body.messages.find((m: any) => m.role === "user");
    assert.deepEqual(user.content, [{ type: "text", text: "Say hi." }]);
  });
});

describe("tool-result content on pi 1.6.1", () => {
  const toolMessage = (body: Record<string, any>) => {
    const found = body.messages.find((m: any) => m.role === "tool");
    assert.ok(found, "the adapter sent no tool message");
    return found;
  };

  test("the host placeholders a whitespace-only result itself", async () => {
    // pi-ai 1.6.1 substitutes "(no tool output)" for a blank joined result
    // (api/openai-completions.js:1086-1087), so no sanitizing hook is needed.
    const body = await capture(model("step-3.5-flash"), { toolResultText: "\n" });
    assert.equal(toolMessage(body).content, "(no tool output)");
    assert.equal(/\S/.test(toolMessage(body).content), true);
  });

  test("real tool output is passed through byte for byte", async () => {
    const text = "Paris: 12°C, rain\n";
    const body = await capture(model("step-3.5-flash"), { toolResultText: text });
    assert.equal(toolMessage(body).content, text);
  });
});

describe("reasoning_effort mapping across the whole catalog", () => {
  const expected: Record<ThinkingLevel, string | null> = {
    minimal: "low",
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "high",
    max: "high",
  };

  test("every level maps onto low/medium/high, never a pi-internal name", async () => {
    const legal = new Set(["low", "medium", "high"]);
    for (const id of CATALOG_BY_ID.keys()) {
      if (CATALOG_BY_ID.get(id)!.thinking.kind !== "effort") continue;
      for (const [level, value] of Object.entries(expected)) {
        const body = await capture(model(id), { reasoning: level as ThinkingLevel });
        const effort = body.reasoning_effort as string | undefined;
        assert.equal(effort, value, `${id} at ${level}`);
        assert.ok(legal.has(effort!), `${id} at ${level} sent ${effort}`);
      }
    }
  });

  test("off (reasoning omitted) sends no reasoning_effort field at all", async () => {
    // `off: null` hides the level; with no supported `off` token the OpenAI
    // branch emits nothing rather than leaking pi's internal name.
    for (const id of CATALOG_BY_ID.keys()) {
      if (CATALOG_BY_ID.get(id)!.thinking.kind !== "effort") continue;
      const body = await capture(model(id));
      assert.equal("reasoning_effort" in body, false, `${id} leaked a reasoning field at off`);
    }
  });

  test("non-reasoning models never receive a thinking field", async () => {
    for (const id of ["step-1o-turbo-vision", "step-router-v1"]) {
      for (const level of Object.keys(expected) as ThinkingLevel[]) {
        const body = await capture(model(id), { reasoning: level });
        assert.equal("reasoning_effort" in body, false, `${id} at ${level}`);
      }
    }
  });

  test("the shared map only ever produces gateway-legal strings", () => {
    const values = Object.values(STEPFUN_EFFORT).filter((v): v is string => typeof v === "string");
    assert.deepEqual([...new Set(values)].sort(), ["high", "low", "medium"]);
  });
});
