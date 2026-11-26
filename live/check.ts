/**
 * Live checks against the real StepFun gateway — the items the offline suite
 * cannot cover (README § "What is verified live, and how"). Not part of
 * `npm test`: run explicitly with `npm run live`.
 *
 * Cost discipline, stated per SKILL.md Phase 5:
 *   - the DEFAULT run is free by construction. Every check is either a GET
 *     listing or a pre-inference rejection (401/403/404/400). No generation is
 *     attempted, so a bare `npm run live` cannot spend anything.
 *   - `--billed` opts into three bounded generations (`max_tokens <= 64`, tiny
 *     prompts). They prove what a rejection cannot: that pi's actual wire shape
 *     (a text-only `content` parts array) is accepted, that streaming usage
 *     arrives, and that a tool round-trip returns `toolUse`. Itemise every row.
 *
 * The harness uses the same adapter `index.ts` registers and the same
 * channel/base resolution; it does not bypass production code paths.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import {
  normalizeContext,
  type AssistantMessage,
  type Context,
  type Model,
  type ThinkingLevel,
  type Tool,
  type ToolResultMessage,
  type Usage,
} from "@earendil-works/pi-ai";
// pi 1.5.0+: TypeBox is not re-exported by pi-ai; the builder comes from the
// host's bundled copy (linked by scripts/link-pi.mjs).
import { Type } from "typebox";
import { CATALOG_BY_ID } from "../catalog.ts";
import {
  clarifyAuthError,
  classifyStepFunError,
} from "../errors.ts";
import {
  DEFAULT_CNY_PER_USD,
  entryToModel,
  PROVIDER_ID,
  resolveBaseUrl,
  resolveChannel,
  cnyToUsd,
} from "../models.ts";


const BILLED = process.argv.includes("--billed");
const CHANNEL = resolveChannel();
const BASE_URL = resolveBaseUrl();

let failures = 0;
const ledger: string[] = [];

function report(name: string, ok: boolean | "skip", detail: string): void {
  const tag = ok === true ? "PASS" : ok === "skip" ? "SKIP" : "FAIL";
  if (ok === false) failures++;
  console.log(`\n[${tag}] ${name}\n${detail.replace(/^/gm, "  ")}`);
}

function loadKey(): string {
  if (process.env.STEPFUN_API_KEY?.trim()) return process.env.STEPFUN_API_KEY.trim();
  try {
    const auth = JSON.parse(readFileSync(join(getAgentDir(), "auth.json"), "utf8")) as Record<
      string,
      { type?: string; key?: string }
    >;
    const key = auth[PROVIDER_ID]?.key?.trim();
    if (key) return key;
  } catch {
    // fall through to the error below
  }
  throw new Error(
    `no StepFun key: set STEPFUN_API_KEY or run /login ${PROVIDER_ID} (the harness never half-checks)`,
  );
}

const KEY = loadKey();
const api = openAICompletionsApi();

function model(id: string): Model<"openai-completions"> {
  const entry = CATALOG_BY_ID.get(id);
  if (!entry) throw new Error(`${id} not in catalog`);
  return entryToModel(entry, BASE_URL, DEFAULT_CNY_PER_USD) as Model<"openai-completions">;
}

async function postChat(
  path: string,
  body: Record<string, unknown>,
  apiKey: string = KEY,
): Promise<{ status: number; body: string }> {
  const response = await fetch(`${BASE_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.text() };
}

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** A transcript ending in a tool result, matching pi's real agent shape. */
function toolTranscript(toolResultText: string, toolName: string): Context["messages"] {
  const assistant: AssistantMessage = {
    role: "assistant",
    content: [{ type: "toolCall", id: "call_1", name: toolName, arguments: {} }],
    api: "openai-completions",
    provider: PROVIDER_ID,
    model: "step-3.5-flash",
    usage: ZERO_USAGE,
    stopReason: "toolUse",
    timestamp: Date.now(),
  };
  const toolResult: ToolResultMessage = {
    role: "toolResult",
    toolCallId: "call_1",
    toolName,
    content: [{ type: "text", text: toolResultText }],
    isError: false,
    timestamp: Date.now(),
  };
  return [
    { role: "user", content: `Call ${toolName}, then say ok.`, timestamp: Date.now() },
    assistant,
    toolResult,
    { role: "user", content: "Continue.", timestamp: Date.now() },
  ];
}

interface LiveResult {
  status: number;
  errorMessage: string | undefined;
  stopReason: string | undefined;
  text: string;
  reasoning: string;
  toolCalls: number;
  usage: Usage;
  sent: Record<string, any>;
}

async function run(
  target: Model<"openai-completions">,
  options: {
    prompt?: string;
    userContent?: unknown;
    reasoning?: ThinkingLevel;
    maxTokens?: number;
    tools?: Tool[];
    toolResultText?: string;
  } = {},
): Promise<LiveResult> {
  const ctx = normalizeContext({
    systemPrompt: "You are concise. Answer briefly.",
    messages:
      options.toolResultText !== undefined
        ? toolTranscript(options.toolResultText, options.tools?.[0]?.name ?? "get_weather")
        : [
            {
              role: "user",
              content: (options.userContent ?? options.prompt ?? "Say ok.") as any,
              timestamp: Date.now(),
            },
          ],
    tools: options.tools,
  });

  let status = 0;
  let text = "";
  let reasoning = "";
  let toolCalls = 0;
  let errorMessage: string | undefined;
  let stopReason: string | undefined;
  let final: AssistantMessage | undefined;
  let sent: Record<string, any> = {};

  const tee: typeof fetch = (async (input: any, init: any) => {
    const res = await fetch(input, init);
    status = res.status;
    return res;
  }) as typeof fetch;

  const stream = api.streamSimple(target, ctx, {
    apiKey: KEY,
    reasoning: options.reasoning,
    maxTokens: options.maxTokens ?? 8,
    onPayload: (body) => {
      sent = body as Record<string, any>;
    },
    fetch: tee,
  });

  for await (const event of stream) {
    if (event.type === "done") {
      final = event.message;
      stopReason = `done:${event.reason}`;
    }
    if (event.type === "error") {
      errorMessage = event.error.errorMessage;
      final = event.error;
      stopReason = `error:${event.reason}`;
    }
    if (event.type === "text_delta") text += event.delta;
    if (event.type === "thinking_delta") reasoning += event.delta;
    if (event.type === "toolcall_end") toolCalls++;
  }

  return {
    status,
    errorMessage,
    stopReason,
    text,
    reasoning,
    toolCalls,
    usage: final?.usage ?? ZERO_USAGE,
    sent,
  };
}

function costOf(id: string, usage: Usage): number {
  const cny = CATALOG_BY_ID.get(id)!.cny;
  return (
    (usage.input * cnyToUsd(cny.input, DEFAULT_CNY_PER_USD)) / 1e6 +
    (usage.output * cnyToUsd(cny.output, DEFAULT_CNY_PER_USD)) / 1e6 +
    (usage.cacheRead * cnyToUsd(cny.cacheRead, DEFAULT_CNY_PER_USD)) / 1e6
  );
}

async function main(): Promise<void> {
  console.log(
    `stepfun live checks — channel=${CHANNEL} base=${BASE_URL} billed=${BILLED}\n` +
      `free by construction unless --billed is passed; keys are never printed.`,
  );

  // A. authenticated listing (GET; free).
  {
    const response = await fetch(`${BASE_URL}/models`, {
      headers: { authorization: `Bearer ${KEY}` },
    });
    const body = await response.text();
    if (response.status !== 200) {
      report("A: GET /models", false, `status ${response.status}: ${body.slice(0, 200)}`);
    } else {
      // Raw listing ids, not the overlay-filtered parse: this check is about
      // what the channel actually serves, including the curated rows.
      const listed = new Set(
        (JSON.parse(body).data as Array<{ id?: string }>)
          .map((entry) => entry.id?.toLowerCase())
          .filter((id): id is string => !!id),
      );
      // The listing endpoint is channel-scoped: a key without a premium plan
      // lists fewer ids than the curated catalog, which is an entitlement fact,
      // not a plugin failure. Report coverage, do not fail on it.
      const missing = [...CATALOG_BY_ID.keys()].filter((id) => !listed.has(id));
      report(
        "A: GET /models (free)",
        true,
        `${listed.size} gateway ids; catalog rows absent from this channel/key: ${
          missing.join(", ") || "none"
        }`,
      );
    }
  }

  // B. garbage key → 401 invalid_api_key, clarified (free rejection).
  {
    const { status, body } = await postChat(
      "/chat/completions",
      { model: "step-3.5-flash", messages: [{ role: "user", content: "x" }], max_tokens: 1 },
      "sk_definitely_not_a_real_stepfun_key",
    );
    const composed = `${status}: ${body}`;
    const kind = classifyStepFunError(composed);
    const clarified = clarifyAuthError(composed);
    report(
      "B: bad key is rejected and clarified (free)",
      status === 401 && kind === "auth" && !!clarified?.includes("/login stepfun"),
      `status ${status}; kind=${kind ?? "none"}; rewrite=${clarified ? "yes" : "no"}`,
    );
  }

  // C. max_tokens range validation (free rejection).
  {
    const { status, body } = await postChat("/chat/completions", {
      model: "step-3.5-flash",
      messages: [{ role: "user", content: "x" }],
      max_tokens: 0,
    });
    if (status === 400) {
      report("C: max_tokens=0 rejected (free)", true, `status 400: ${body.slice(0, 160)}`);
    } else if (status === 402) {
      report(
        "C: max_tokens=0 rejected (free)",
        "skip",
        `status 402 quota before validation on this channel — param validation order unverified here`,
      );
    } else {
      report("C: max_tokens=0 rejected (free)", false, `status ${status}: ${body.slice(0, 160)}`);
    }
  }

  // D. impossible model id → model_invalid (free rejection).
  {
    const { status, body } = await postChat("/chat/completions", {
      model: "__pi_probe_definitely_not_a_model__",
      messages: [{ role: "user", content: "x" }],
      max_tokens: 1,
    });
    if (status === 404) {
      report("D: impossible model rejected (free)", true, `status 404: ${body.slice(0, 160)}`);
    } else if (status === 402) {
      report(
        "D: impossible model rejected (free)",
        "skip",
        "status 402 quota before model validation on this channel — oracle inconclusive here",
      );
    } else {
      report("D: impossible model rejected (free)", false, `status ${status}: ${body.slice(0, 160)}`);
    }
  }

  if (!BILLED) {
    console.log("\n--billed not set: skipping the three bounded generations.");
    console.log(`ledger rows: ${ledger.length}`);
    if (failures > 0) process.exitCode = 1;
    return;
  }

  // E. pi's real wire shape (text-only parts array) accepted, usage arrives.
  {
    const r = await run(model("step-3.5-flash"), {
      userContent: [{ type: "text", text: "Say ok." }],
      reasoning: "low",
      maxTokens: 8,
    });
    ledger.push(`E chat parts-array status=${r.status} usage=${r.usage.input}/${r.usage.output}`);
    report(
      "E: parts-array user turn accepted + streaming usage (billed, max_tokens=8)",
      r.status === 200 && !r.errorMessage && r.usage.input > 0 && r.usage.output > 0,
      [
        `status ${r.status}; stop=${r.stopReason}; text=${JSON.stringify(r.text)}; reasoning=${JSON.stringify(r.reasoning)}`,
        `usage input=${r.usage.input} output=${r.usage.output} cacheRead=${r.usage.cacheRead}`,
        `cost at catalog rate ≈ $${costOf("step-3.5-flash", r.usage).toFixed(6)}`,
      ].join("\n"),
    );
  }

  // F. tool round-trip.
  {
    const weather: Tool = {
      name: "get_weather",
      description: "Look up the weather for a city.",
      parameters: Type.Object({ city: Type.String() }),
    };
    const r = await run(model("step-3.5-flash"), {
      prompt: "Weather in Paris? Use the get_weather tool, then say ok.",
      tools: [weather],
      reasoning: "low",
      maxTokens: 64,
    });
    ledger.push(`F tool round-trip status=${r.status} stop=${r.stopReason} usage=${r.usage.input}/${r.usage.output}`);
    report(
      "F: tool round-trip (billed, max_tokens=64)",
      r.status === 200 && !r.errorMessage && r.toolCalls > 0,
      `status ${r.status}; stop=${r.stopReason}; tool calls=${r.toolCalls}; text=${JSON.stringify(r.text)}`,
    );
  }

  // G. replay of a real agent turn ending in a blank tool result.
  {
    const weather: Tool = {
      name: "get_weather",
      description: "Look up the weather for a city.",
      parameters: Type.Object({ city: Type.String() }),
    };
    const r = await run(model("step-3.5-flash"), {
      toolResultText: "\n",
      tools: [weather],
      reasoning: "low",
      maxTokens: 8,
    });
    ledger.push(`G blank-tool replay status=${r.status} usage=${r.usage.input}/${r.usage.output}`);
    report(
      "G: blank tool-result replay accepted (billed, max_tokens=8)",
      r.status === 200 && !r.errorMessage,
      `status ${r.status}; stop=${r.stopReason}; tool message content=${JSON.stringify(
        (r.sent.messages ?? []).find((m: any) => m.role === "tool")?.content,
      )}`,
    );
  }

  console.log(`\nledger rows (${ledger.length}):`);
  for (const row of ledger) console.log(`  ${row}`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
