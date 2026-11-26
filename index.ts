/**
 * StepFun (阶跃星辰) provider for pi.
 *
 * Registers `stepfun` as a first-class pi-ai provider: the curated chat catalog
 * (measured context windows, CNY-derived USD pricing), StepFun's
 * `reasoning_effort` thinking control, `/login`, an additive live `/models`
 * overlay, and readable error paths for the four measured gateway rejections
 * (401 invalid key, 403 real-name required, 402 quota/balance, 400 no active
 * Step Plan subscription).
 *
 * Billing channels: the default is pay-as-you-go `https://api.stepfun.com/v1`;
 * `STEPFUN_CHANNEL=plan` moves the whole catalog to
 * `https://api.stepfun.com/step_plan/v1`. The two channels are independent
 * quotas behind one key, so the 402 rewrite names both instead of telling the
 * user to rotate a key the gateway already accepted.
 *
 * Surfaces: only OpenAI Chat Completions is registered. StepFun also serves
 * Anthropic Messages (`output_config.effort`) and OpenAI Responses
 * (`reasoning.effort`); both were measured on 2026-11-26 and deliberately left
 * out — see README § Surfaces for the three-state table, including the
 * measured per-model Responses support matrix and the Anthropic base-URL trap
 * (`/v1` must be omitted because pi appends `/v1/messages`).
 *
 * Request shape: no `before_provider_request` hook is registered. Every shape
 * pi emits is captured offline by `test/wire-format.test.ts`; whether the
 * gateway accepts a text-only `content` parts array (the shape pi sends for
 * agent user turns) was NOT live-verified — it needs one bounded generation,
 * which the $0 research budget did not cover. Recorded here rather than
 * papered over with a speculative rewrite.
 */

// NOTE on this import: pi's extension loader aliases the bare
// "@earendil-works/pi-ai" specifier to pi-ai's compat entrypoint, a strict
// superset of the core one that re-exports `openAICompletionsApi`. Subpaths
// other than /compat, /oauth and /providers/all are NOT aliased. tsconfig.json
// mirrors the loader's alias so `npm run typecheck` sees what pi sees. This is
// the only pi-runtime-only import in the package; everything else lives in
// modules plain Node can load, which is what makes them testable.
import { openAICompletionsApi } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  clarifyStepFunError,
  shouldClarify,
  type ClarifiedKind,
} from "./errors.ts";
import { API_KEYS_URL, PROVIDER_ID } from "./models.ts";
import { buildStepFunProvider } from "./provider.ts";

const HELP_CONTENT: Record<ClarifiedKind, string> = {
  auth:
    `${PROVIDER_ID}: the API key is missing, invalid or revoked (HTTP 401 ` +
    "`invalid_api_key`). An exhausted balance is a different error (HTTP 402 " +
    "`quota_exceeded`), so rotating a working key will not help. Check the key " +
    `at ${API_KEYS_URL}, then run \`/login ${PROVIDER_ID}\` or update \`STEPFUN_API_KEY\`.`,
  identity:
    `${PROVIDER_ID}: real-name verification is required before this account can call ` +
    "the API (HTTP 403 `real_name_required`). The key itself was accepted. Complete it at " +
    "https://account.stepfun.com/security?action=realname, then retry.",
  quota:
    `${PROVIDER_ID}: no usable balance/quota on this channel (HTTP 402 ` +
    "`quota_exceeded`). " +
    "Pay-as-you-go `/v1` spends cash balance; Step Plan spends Credit quota. On the probed " +
    "account the key was accepted, the balance was voucher-only, and `/v1` answered 402 while " +
    `the plan channel served it. Top up at ${API_KEYS_URL} or switch with \`STEPFUN_CHANNEL\`.`,
  "no-plan":
    `${PROVIDER_ID}: \`STEPFUN_CHANNEL=plan\` was selected but this account has no active ` +
    "Step Plan subscription (HTTP 400). Unset `STEPFUN_CHANNEL` to use pay-as-you-go `/v1`, " +
    "or subscribe in the StepFun console.",
};

export default function (pi: ExtensionAPI) {
  // Transient rewrite: replaces the error bubble's errorMessage so the user
  // sees the actionable sentence while the original body stays quoted inside
  // it. Guarded on the message's own provider and on error stops.
  pi.on("message_end", (event) => {
    const message = event.message;
    if (message.role !== "assistant") return;
    if (message.stopReason !== "error") return;
    if (message.provider !== PROVIDER_ID) return;

    const clarified = clarifyStepFunError(message.errorMessage ?? "");
    if (!clarified) return;
    return { message: { ...message, errorMessage: clarified } };
  });

  // Persistent help, TUI only. Appending an entry after the errored assistant
  // message would make `pi -p` print nothing (its last-message check requires
  // role === "assistant"), so print/json mode keeps only the rewritten bubble.
  // Deduped per kind so a re-emitted turn cannot stack entries.
  pi.on("turn_end", (event, ctx) => {
    if (!ctx.hasUI) return;
    if (event.outcome !== "error") return;
    const msg = event.message as unknown as {
      role: string;
      stopReason?: string;
      provider?: string;
      errorMessage?: string;
    };
    const kind = shouldClarify(msg);
    if (!kind) return;
    const customType = `stepfun-${kind}-help`;
    if (event.entries.some((e) => (e as { customType?: string }).customType === customType))
      return;
    return {
      entries: [
        ...event.entries,
        { type: "custom_message", customType, content: HELP_CONTENT[kind], display: true },
      ],
    };
  });

  pi.registerProvider(buildStepFunProvider(openAICompletionsApi()));
}
