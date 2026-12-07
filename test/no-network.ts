/**
 * Offline-suite guard and loader alias.
 *
 * Loaded as a preload (`node --test --import ./test/no-network.ts`) so the whole
 * run:
 *
 *  1. has `globalThis.fetch` replaced with a throwing stub — a test that
 *     accidentally dials the real StepFun API fails loudly instead of spending
 *     credits, making "offline tests" a property of the suite rather than a
 *     claim about it;
 *  2. resolves the bare "@earendil-works/pi-ai" specifier to pi-ai's `compat`
 *     entrypoint, exactly as pi's extension loader does. Plain Node resolves it
 *     to `dist/index`, which does not export `openAICompletionsApi`, so without
 *     this mirror `index.ts` (the one pi-runtime-coupled file) could not be
 *     imported by the entry test;
 *  3. isolates the three ambient environment switches this provider reads.
 *     The plugin is *supposed* to honour `STEPFUN_CHANNEL`, `STEPFUN_BASE_URL`
 *     and `STEPFUN_CNY_PER_USD` at runtime — that is its channel/override/FX
 *     contract — so the default arguments of `resolveBaseUrl()` and
 *     `cnyPerUsd()` must keep reading `process.env`. The consequence is that a
 *     developer who exports `STEPFUN_CHANNEL=plan` cannot then run the suite:
 *     `buildStepFunProvider(api)` legitimately resolves to the Step Plan
 *     endpoint and the assertions on the default base URL fail. Deleting those
 *     variables here, before any source file is imported, makes the suite
 *     hermetic without weakening what it asserts.
 *
 *     Tests that need a switch still pass it explicitly — `buildStepFunProvider`
 *     takes a `baseUrl` argument and the resolver tests take an `EnvReader` — so
 *     nothing in the suite depends on ambient state.
 */

import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@earendil-works/pi-ai") {
      return next("@earendil-works/pi-ai/compat", context);
    }
    return next(specifier, context);
  },
});

const blocked = (): never => {
  throw new Error("network blocked: the offline test suite must not dial out");
};

globalThis.fetch = blocked as unknown as typeof fetch;

// Keep in sync with BASE_URL_ENV_VAR / CHANNEL_ENV_VAR / FX_ENV_VAR in models.ts.
// Spelled out rather than imported because a preload must not import the module
// tree it is isolating (that would evaluate it with the ambient values intact).
for (const name of ["STEPFUN_CHANNEL", "STEPFUN_BASE_URL", "STEPFUN_CNY_PER_USD"]) {
  delete process.env[name];
}
