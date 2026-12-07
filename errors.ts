/**
 * Error-message clarification for the StepFun gateway.
 *
 * Every pattern below comes from a body recorded during the 2026-11-26 probe
 * run (`raw/probe-results.json` seq 25–28, 41–66, 81–83, 97–98, 100); none is
 * invented. pi flattens the OpenAI-shaped envelope into
 * `<status>: {"message":…,"type":…}`, so the matchers read that composed form.
 *
 * What is here:
 *   - HTTP 401 `invalid_api_key` — missing/invalid/revoked key → actionable
 *     credential sentence (console + `/login stepfun` + `STEPFUN_API_KEY`).
 *   - HTTP 403 `real_name_required` — the account has not completed real-name
 *     verification → the verification URL from the body.
 *   - HTTP 402 `quota_exceeded` — the account has no usable balance on the
 *     selected channel. Measured on a probe account whose entire balance was
 *     voucher credit (cash balance zero): `/v1` inference answered 402 while
 *     the Step Plan channel served the same key.
 *     So this names both channels instead of telling the user to rotate a key
 *     that was accepted.
 *   - HTTP 400 `request_params_invalid` "you have no active step plan
 *     subscription" — `STEPFUN_CHANNEL=plan` was selected without a plan.
 *
 * What is deliberately NOT here: an overflow rewrite. No overflow body was
 * recorded (the oversized-prompt probe is gated behind `ALLOW_RISKY` in the
 * research harness precisely because an accepted request would be billed), and
 * inventing a pattern from documentation would be a classifier claim with no
 * measurement behind it. pi's built-in overflow classifiers therefore run
 * unchanged, including their usage-based silent-overflow paths; see README
 * § "What is verified live, and how".
 *
 * Negative safety: every rewrite keeps the original text and avoids pi's
 * retry/overflow vocabulary except where quoted from the original. Tests assert
 * against pi's real `isRetryableAssistantError` / `isContextOverflow` that the
 * raw and rewritten forms are neither retryable nor compaction triggers.
 */

import { API_KEYS_URL, PROVIDER_ID } from "./models.ts";

/** Measured 401 envelope: {"message":"Incorrect API key provided","type":"invalid_api_key"}. */
const AUTH_RE = /invalid_api_key|incorrect api key provided/i;

/** Measured 403 envelope: type real_name_required. */
const IDENTITY_RE = /real_name_required|identity verification is required/i;

/** Measured 402 envelope: type quota_exceeded. */
const QUOTA_RE = /quota_exceeded|exceeded your current quota/i;

/** Measured 400 envelope on the Step Plan channel with no subscription. */
const NO_PLAN_RE = /no active step plan subscription/i;

export type ClarifiedKind = "auth" | "identity" | "quota" | "no-plan";

/**
 * Classify a composed StepFun error message. First match wins; the order is
 * specificity, not frequency: quota before identity/auth because a 402 is the
 * more precise billing claim, and no-plan before auth because the plan check
 * fires on a valid key.
 */
export function classifyStepFunError(errorMessage: string): ClarifiedKind | null {
  const trimmed = errorMessage.trim();
  if (!trimmed) return null;
  if (QUOTA_RE.test(trimmed)) return "quota";
  if (IDENTITY_RE.test(trimmed)) return "identity";
  if (NO_PLAN_RE.test(trimmed)) return "no-plan";
  if (AUTH_RE.test(trimmed)) return "auth";
  return null;
}

function withOriginal(text: string, errorMessage: string): string {
  return `${text} Original message: ${errorMessage}`;
}

/** Rewrite an auth failure, or undefined when the message is not that case. */
export function clarifyAuthError(errorMessage: string): string | undefined {
  if (!AUTH_RE.test(errorMessage.trim())) return undefined;
  return withOriginal(
    `${PROVIDER_ID}: authentication failed (HTTP 401, invalid_api_key). The API key is ` +
      "missing, invalid or revoked — an exhausted balance is a *different* error (HTTP 402 " +
      "`quota_exceeded`), so rotating a working key will not help. Check the key in the " +
      `StepFun console (${API_KEYS_URL}, 开放平台 → 账号管理 → 接口密钥), then run ` +
      `/login ${PROVIDER_ID} or update STEPFUN_API_KEY.`,
    errorMessage,
  );
}

/** Rewrite the real-name-verification rejection, or undefined otherwise. */
export function clarifyIdentityError(errorMessage: string): string | undefined {
  if (!IDENTITY_RE.test(errorMessage.trim())) return undefined;
  return withOriginal(
    `${PROVIDER_ID}: real-name verification is required before this account can call the ` +
      "API (HTTP 403, real_name_required). The key itself was accepted. Complete verification " +
      "at https://account.stepfun.com/security?action=realname, then retry.",
    errorMessage,
  );
}

/** Rewrite the exhausted-balance/quota rejection, or undefined otherwise. */
export function clarifyQuotaError(errorMessage: string): string | undefined {
  if (!QUOTA_RE.test(errorMessage.trim())) return undefined;
  return withOriginal(
    `${PROVIDER_ID}: the account has no usable balance/quota on this channel (HTTP 402, ` +
      "quota_exceeded). Pay-as-you-go `/v1` spends the cash balance and Step Plan spends Credit " +
      "quota; on the probed account the key was accepted, the balance was voucher-only, and `/v1` " +
      "answered 402 while the Step Plan channel served it (measured 2026-11-26). Check billing in " +
      `the console (${API_KEYS_URL}), top up the right channel, or switch with ` +
      "STEPFUN_CHANNEL=plan (or unset it to use pay-as-you-go).",
    errorMessage,
  );
}

/** Rewrite the "no active step plan subscription" rejection, or undefined otherwise. */
export function clarifyNoPlanError(errorMessage: string): string | undefined {
  if (!NO_PLAN_RE.test(errorMessage.trim())) return undefined;
  return withOriginal(
    `${PROVIDER_ID}: STEPFUN_CHANNEL=plan was selected but this account has no active Step Plan ` +
      "subscription (HTTP 400, request_params_invalid). Unset STEPFUN_CHANNEL to use the " +
      "pay-as-you-go /v1 channel, or subscribe in the StepFun console.",
    errorMessage,
  );
}

/**
 * Dispatch one rewrite by classification. Returns undefined when the message
 * is not one of the four measured cases (including an already-rewritten one).
 */
export function clarifyStepFunError(errorMessage: string): string | undefined {
  switch (classifyStepFunError(errorMessage)) {
    case "quota":
      return clarifyQuotaError(errorMessage);
    case "identity":
      return clarifyIdentityError(errorMessage);
    case "no-plan":
      return clarifyNoPlanError(errorMessage);
    case "auth":
      return clarifyAuthError(errorMessage);
    default:
      return undefined;
  }
}

/** True when an assistant message is a StepFun error worth clarifying. */
export function shouldClarify(message: {
  role: string;
  stopReason?: string;
  provider?: string;
  errorMessage?: string;
}): ClarifiedKind | null {
  if (
    message.role !== "assistant" ||
    message.stopReason !== "error" ||
    message.provider !== PROVIDER_ID ||
    typeof message.errorMessage !== "string"
  ) {
    return null;
  }
  return classifyStepFunError(message.errorMessage);
}
