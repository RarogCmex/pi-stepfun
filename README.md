# pi-stepfun

[StepFun (阶跃星辰)](https://platform.stepfun.com/) provider for the
[pi coding agent](https://github.com/earendil-works/pi-coding-agent): a curated
chat catalog with measured context windows, CNY-derived USD pricing,
`reasoning_effort` thinking control, `/login`, an additive live `/models`
overlay, and readable messages for the gateway's four measured failures.

Built against the installed **pi 1.6.1** / `@earendil-works/pi-ai` 1.6.1.

```bash
node scripts/link-pi.mjs     # one-time: link the installed pi's packages (gitignored)
npm run typecheck            # tsc -p tsconfig.json, exit 0
npm test                     # offline suite, no network (preload blocks fetch)
npm run live                 # free-by-construction live checks (needs a key)
npm run live -- --billed     # + three bounded generations
```

Install into pi as usual (`pi install git:github.com/RarogCmex/pi-stepfun@main`,
or `pi install ./` from a checkout); the manifest entry is
`pi.extensions: ["./index.ts"]`.

## Auth, channels, endpoints

| Variable | Meaning |
|---|---|
| `STEPFUN_API_KEY` | API key (also written by `/login stepfun`) |
| `STEPFUN_CHANNEL` | `pay` (default) or `plan` |
| `STEPFUN_BASE_URL` | escape hatch; overrides the channel entirely |
| `STEPFUN_CNY_PER_USD` | FX override; default `6.7252` (house rate dated 2026-09-15) |

One key reaches two independent billing channels:

- **pay-as-you-go** — `https://api.stepfun.com/v1` (default). Balance-billed CNY;
  vouchers and cash are separate balances.
- **Step Plan** — `https://api.stepfun.com/step_plan/v1` with
  `STEPFUN_CHANNEL=plan`. Credit-quota subscription; `/step_plan/v1/usage`
  exposes the buckets.

An unrecognised `STEPFUN_CHANNEL` value fails open to `pay` rather than
refusing to register. `/login stepfun` stores the key; stored credentials win
over the environment variable, and both paths are trimmed.

## Model table

Six rows, generated from `catalog.ts`. Windows are the live-listing
`max_input_tokens` values measured 2026-11-26, not the marketing page.

| id | context | input | reasoning | ¥/1M in / out / cached | $/1M in / out / cached | notes |
|---|---|---|---|---|---|---|
| `step-5-preview` | 1,024,000 | text, image | low/medium/high | 7 / 20 / 0.70 | 1.040861 / 2.973889 / 0.104086 | video advertised; pi cannot attach video |
| `step-3.7-flash` | 262,144 | text, image | low/medium/high | 1.35 / 8.10 / 0.27 | 0.200738 / 1.204425 / 0.040148 | video advertised; pi cannot attach video |
| `step-3.5-flash` | 262,144 | text | low/medium/high | 0.70 / 2.10 / 0.14 | 0.104086 / 0.312258 / 0.020817 | |
| `step-3.5-flash-2603` | 262,144 | text | low/medium/high | 0.70 / 2.10 / 0.14 | 0.104086 / 0.312258 / 0.020817 | see contradiction note below |
| `step-1o-turbo-vision` | 32,000 | text, image | none (`enable_reason:false`) | 2.50 / 8.00 / 0.50 | 0.371736 / 1.189556 / 0.074347 | 60 images/request, ≤20 MB |
| `step-router-v1` | 262,144 | text | none (router ignores effort) | unpriced | 0 / 0 / 0 | bills whichever engine it routes to; pi shows $0.00 |

Converted values use `DEFAULT_CNY_PER_USD = 6.7252`; the date is in
`models.ts`. The `.com` CNY price page is authoritative for this host; the
international `.ai` USD list was treated only as a cross-check hypothesis.

### Deliberate exclusions

- Audio/speech/search/GUI/image-edit/embedding families: `step-tts-*`,
  `step-asr*`, `stepaudio-*`, `step-audio-*`, `step-1o-audio`, `dr-search-api`,
  `search-image`.
- `step-gui` (Model Lab): documented free but concurrency 1 and explicitly not
  guaranteed online — unsuitable as a coding-agent default. It was used once as
  a documented-free wire-shape probe, never registered.
- Retired ids from the deprecations page: `step-2x-large`, `step-image-edit-2`,
  `step-1x-edit`, `step-1-8k`, `step-1-32k`, `step-1v-*`, `step-2-mini`,
  `step-1o-vision-32k`, `step-2-16k`, `step-3`, `step-1x-medium`.

The discovery overlay applies one predicate, **known = registered ∪
deliberately excluded**, alias-normalised, so a refresh can neither re-add an
excluded id nor overwrite a curated row. Unknown ids get family-guessed windows
and zero cost.

## Surfaces — three states, dated

Only **OpenAI Chat Completions** is registered (`api: "openai-completions"`).

| Surface | State (2026-11-26) | Evidence / reason |
|---|---|---|
| OpenAI Chat Completions | **registered** | `POST {base}/chat/completions` answered 200 for every catalog model on `/step_plan/v1`; usage and `finish_reason` observed |
| Anthropic Messages | **exists, deliberately not added** | `POST /step_plan/v1/messages` answered 200 for all five probed plan models. Trap: pi appends `/v1/messages` to `baseUrl`, so the base must be `https://api.stepfun.com/step_plan` (no `/v1`); with the registered `/v1` base it would call `/step_plan/v1/v1/messages`. Not added because chat already covers the capability and a third auth/streaming dialect buys nothing |
| OpenAI Responses | **exists partially, deliberately not added** | 200 on `step-3.7-flash`, `step-5-preview`, `step-router-v1`; **400 `request_params_invalid` "this model is not enabled for the Responses API"** on `step-3.5-flash`; `/v1` unproven (the probed account answered 402 there). Also: no documented off switch, `max_output_tokens` bounds reasoning **and** answer, and the route is undocumented for Step Plan |

**Deviation from the standing house priority (Responses first), recorded so it
is not silently reverted:** Responses is the preferred surface when a gateway
serves it uniformly. Here the measured matrix is mixed (three of five models),
the default `/v1` channel could not be probed past its 402 voucher wall, and
the surface's own docs do not cover the channel that does work. Chat is the
universal floor for this catalog, and the mixed per-model pinning plus a second
thinking dialect was not justified by the $0 evidence budget. The full matrix
is in `research/providers/stepfun/report.md` and `raw/probe-results.json`.

## Thinking

`reasoning_effort` is the documented control with values `low` / `medium` /
`high`. pi's levels map as `minimal|low → low`, `medium → medium`,
`high → high`; `off`, `xhigh` and `max` are hidden (`null`), because the
gateway has no documented off switch and every bounded probe returned
reasoning even when no effort was sent. A request for `off` clamps upward to
`minimal`/`low` instead of leaking a pi-internal level name.

Measured contradictions kept visible:

- The Step 3.5 Flash guide claims `-2603` accepts only `low`/`high`; the live
  listing advertises `low`/`medium`/`high`. The machine-readable listing wins
  and the row notes the disagreement. Acceptance of `medium` is not conclusive
  by itself because the gateway also accepted-and-ignored a bogus effort value.
- `reasoning_content` and `reasoning` both came back without
  `reasoning_format`; the docs disagree about whether the field needs
  `reasoning_format="deepseek-style"`. No rewrite is applied.

## Errors

Four rewrites, each derived from a recorded 2026-11-26 response body and each
keeping the original text:

| Status | Kind | Rewrite |
|---|---|---|
| 401 | `invalid_api_key` | credential causes, console link, `/login stepfun`, `STEPFUN_API_KEY` |
| 403 | `real_name_required` | verification URL from the body; says the key was accepted |
| 402 | `quota_exceeded` | names cash balance vs Step Plan Credit quota; says the key was accepted and vouchers did not cover `/v1` on the probed account |
| 400 | no active Step Plan subscription | explains `STEPFUN_CHANNEL=plan` and the alternative |

`message_end` replaces the error bubble; `turn_end` appends a deduped
`custom_message` **only when `ctx.hasUI`**, so `pi -p` still prints the
rewritten error (an appended entry would make print mode print nothing).
Negative safety is asserted against pi's real `isRetryableAssistantError` /
`isContextOverflow`: raw and rewritten forms are neither retryable nor
compaction triggers, while an untouched 429 stays retryable.

**No overflow rewrite.** No overflow body was recorded (the oversized-prompt
oracle is gated behind `ALLOW_RISKY` precisely because an accepted request
would be billed), so none is invented. pi's built-in overflow classifiers run
unchanged, including their usage-based silent-overflow paths.

**No `before_provider_request` hook.** Every shape pi sends is captured by
`test/wire-format.test.ts` instead of being rewritten. A text-only `content`
parts array (the shape pi sends for agent user turns) was measured accepted by
the chat parser on 2026-11-26 via the documented-free `step-gui` Model Lab id
(HTTP 200, normal usage); no catalog-model generation was spent proving it.

## What is verified live, and how

Evidence outside this repo: `research/providers/stepfun/report.md`,
`raw/probe-results.json` (100 probes), `raw/ledger.jsonl`,
`raw/build-ledger.json`.

- **2026-11-26 research run (free + bounded):** authenticated `/v1/models` and
  `/step_plan/v1/models` listings; per-model retrieve (alive on `/v1`, 404 on
  Step Plan); key/impossible-model oracle; chat/messages/responses surface
  matrix; usage bodies (`prompt_tokens_details.cached_tokens`,
  `completion_tokens_details.reasoning_tokens`); bogus-thinking-value
  acceptance; plan/pay entitlement across seven keys.
- **2026-11-26 build run (free by construction):** `npm run live` on
  `STEPFUN_CHANNEL=plan` passed A–D — authenticated listing (9 ids; the
  vision model is absent from the plan listing, an entitlement fact), garbage
  key 401 clarified, `max_tokens:0` rejected 400, impossible model 404. One
  bounded call on the documented-free `step-gui` proved the parts-array wire
  shape. Spend: **$0** (`raw/build-ledger.json`).
- **2026-11-26 real-pi pass (free half), isolated `HOME` + `PI_CODING_AGENT_DIR`:**
  `pi install git:github.com/RarogCmex/pi-stepfun@main` succeeded; `pi --list-models` listed all six rows with
  the measured windows (`1.0M`/`262.1K`/`32K`), `max-out 16.4K`, thinking
  yes/no per row and image support where advertised; a deliberately dead key
  produced the rewritten 401 sentence on stderr from `pi -p` (print mode).
  Note pi itself hides an authenticated-provider-less catalog from
  `--list-models`; setting any `STEPFUN_API_KEY` makes the provider visible.
- **Offline (every commit):** `npm run typecheck` against pi 1.6.1 types and
  `npm test` — 80 tests, green, with the no-network preload.

## What to verify with a live key

Run `npm run live -- --billed` with a funded key. Still unverified:

1. **Streaming usage / `finish_reason` on a catalog model** — check E.
2. **Tool round-trip** (`stopReason: toolUse`) on a catalog model — check F.
3. **Blank tool-result replay** through a real transcript — check G.
4. **Output cap (`max_tokens` upper bound)** — deliberately not measured; the
   published `maxTokens: 16384` is pi's compaction reserve, not a measured cap.
5. **Overflow wording → auto-compaction** — no recorded body; run one oversized
   prompt manually behind the research `ALLOW_RISKY` gate if ever needed.
6. **`/v1` pay-as-you-go inference for a given key** — entitlement varies per
   key/account; the probed premium key was voucher-only on `/v1`.
7. **Thinking behaviour beyond ≤8-token readouts** (does `low` vs `high`
   measurably change output?), cache-hit accounting, and the two doc
   contradictions above.
8. **`.com` vs `.ai` key portability** and **data retention** — not
   investigated.

## Layout

```
index.ts       pi-runtime boundary: compat adapter import, hooks, registerProvider
provider.ts    createProvider assembly, auth, channel/base resolution
catalog.ts     pure curated data with provenance comments
models.ts      catalog → Model, FX, channel/base, compat flags, family guessers
discovery.ts   authenticated GET /models overlay, known/excluded predicate
errors.ts      the four measured rewrites + negative-safety seams
live/check.ts  free-by-default live harness (--billed opt-in)
test/          offline suite + recorded fixtures
```
