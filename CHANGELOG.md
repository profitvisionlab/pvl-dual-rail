# Changelog

## Unreleased

- Allow explicit Claude Opus 5.5 calls so callers can upgrade selected tasks while retaining existing tier defaults.

## 0.7.0 — 2026-12-13

- Public routing now uses Anthropic Messages directly. Explicit OpenAI calls use Responses directly. This prevents site-level overrides and automatic provider substitution during independent reviews.
- Removed broker adapters, legacy model constants, environment-based public provider chains and public model retries. Use a single approved model ID per direct request. A missing or different response ID stops the call.
- Kept the internal Vertex boundary. Added offline checks for request destinations, usage, tool round trips, invalid responses and isolated failure paths.

## 0.6.0 — 2026-12-13

- Removed OpenRouter and changed the default chain to Together alone. Central policy now requires known destinations and models through every retry.
- Added an exact per-provider model catalog. Each call checks its destination, disallows redirects and verifies the returned model. The result exposes both `requestedModel` and `model`.
- Require explicit public classification for FinOps. Unknown classifications and rails fail before any request.
- Vertex uses an explicit location, managed ADC or a supplied access token, and supported Gemini 3.5 / 3.8 tiers. Cloud Run cannot enable mock mode.
- Replaced the old router tuning prefix with `DUAL_RAIL_`. Run `npm test` offline to check policy, failure paths and provider requests.

## 0.5.0 — 2026-12-11

**Upstream the pvl-os extras so pvl-os can use this repo instead of its own copy.**
Ben (2026-12-11) chose this repo as the single source of truth for dual-rail; the
`pvl-os/lib/dual-rail` fork carried three features this repo lacked.

- **GLM firewall:** `chatComplete({ excludeModels })` strips the given ids from every
  FinOps provider's resolved model list, whatever the tier/task ordering. New exports
  `GLM_MODEL_ID` (OpenRouter, `OPENROUTER_GLM_MODEL`), `GLM_TOGETHER_MODEL_ID`
  (`TOGETHER_GLM_MODEL`) and `GLM_MODEL_IDS`. GLM is not added to any default list.
- **Task-aware lists:** `listFinopsModels(tier, task)` moves `FABLE5_MODEL_ID`
  (`OPENROUTER_FABLE5_MODEL`) to the front for tier 3 + `task: 'code'` when it is in the
  list. New tasks `translate` (tier 2) and `technical` (tier 3).
  `listTierModels(tier, rail, task)` now reports the first configured provider in the
  FinOps chain.
- **Vertex ADC:** with no `VERTEX_ACCESS_TOKEN`, the enterprise adapter gets a token
  through `google-auth-library` (optional peer dependency, loaded lazily), e.g. a Cloud
  Run service account. `isEnterpriseConfigured()` accepts `GOOGLE_APPLICATION_CREDENTIALS`
  again.
- `exports` adds `./adapters/*`.
- Defaults unchanged: chain `together,openrouter`; OpenRouter default lists as before.
- Smoke: 128/128 (11 new checks in `scripts/checks/extras.mjs`).

## 0.4.0 — 2026-09-17

**OpenAI Responses API — lets OpenAI reasoning models use tools.**
OpenAI's reasoning generation (gpt-5.5, gpt-5.6 luna/terra/sol, gpt-6-astra) rejects
"reasoning + function tools" on `/chat/completions` (both OpenAI direct and Lightning:
"Function tools with reasoning_effort are not supported … use /v1/responses").

- New `src/adapters/responses.mjs`: chat-shaped `messages`/`tools`/`toolChoice` →
  Responses `input`/`instructions`/`tools`, and back to the usual result
  (`text`, `toolCalls`, chat-shaped `message`, chat-shaped `usage` with the raw
  Responses usage under `usage.responses`). `store: false`; tool results are sent
  back as `function_call` + `function_call_output` without reasoning items
  (verified live on gpt-5.6-luna and gpt-6-astra).
- `json: true` on Responses moves the system prompt into a developer input
  message and adds a JSON reminder when needed — OpenAI only accepts the word
  "json" inside `input`, not `instructions` (verified live: 400 otherwise).
- New provider **`openai`** (OpenAI direct, `OPENAI_API_KEY`, `OPENAI_TIER{1,2,3}_MODELS`),
  always via `/responses`. The only route for gpt-6-astra with tools.
  **Default chain unchanged** (`together,openrouter`).
- `lightning`: `openai/gpt-5*`, `gpt-6*`, `o*` models **with tools** now go to
  `/responses` automatically; without tools they stay on chat.
  `LIGHTNING_RESPONSES=never` disables this.
- "does not support the Responses API" (gpt-6-astra on Lightning) raises
  `DUAL_RAIL_TOOLS_UNSUPPORTED` without retry, so the next model/provider takes over.
- Results carry `api: 'chat' | 'responses'` through the router.
- Tests 81 → 117 (offline). Live-key round trips through `chatComplete` passed for
  OpenAI direct (luna, gpt-6), Lightning (sol; gpt-6 → terra fallback), chain
  `lightning,openai` (gpt-6 fails on Lightning, OpenAI direct takes over), JSON mode,
  and plain Lightning chat.

## 0.3.1 — 2026-09-17

**Fix:** DeepInfra puts reasoning in `message.reasoning_content`, not `message.reasoning`.
Reasoning models that spent the whole `max_tokens` budget thinking (seen on
Qwen3.5-397B during the ui-i18n benchmark) were reported as
"returned empty content" instead of `DUAL_RAIL_REASONING_EXHAUSTED`, so callers
could not tell "raise maxTokens / turn thinking off" from a provider failure.
New helper `reasoningOf(message)` reads either field; used by the OpenAI-compatible
adapters and OpenRouter. `result.reasoning` is now populated for DeepInfra too.

## 0.3.0 — 2026-09-17

**Live-key verification (2026-09-17)** — see README「真金鑰實測」:
- DeepInfra tool round trips pass on DeepSeek-V4-Flash, Qwen3-Coder-480B Turbo, Kimi-K3.
- Lightning: gemini-2.5-flash and gpt-4.1 pass; Gemini 3／3.5 fail on the tool-result
  turn (gateway drops `thought_signature`); gpt-5.5 rejects tools (gateway forces
  `reasoning_effort`); all Anthropic models returned 503 that day.
- 5xx bodies are now included in error messages. Gateway-wrapped upstream 4xx
  (`status code: 4xx` inside a 500) is no longer retried. Known model×gateway tool
  incompatibilities raise `DUAL_RAIL_TOOLS_UNSUPPORTED` without retry, so the next
  model or provider takes over.

**New providers (FinOps rail):**
- `src/adapters/deepinfra.mjs` — DeepInfra, OpenAI-compatible
  (`https://api.deepinfra.com/v1/openai`). Same-model fallback for Together and
  first choice for long-prefix / translation / structured extraction work.
- `src/adapters/lightning.mjs` — Lightning AI, OpenAI-compatible aggregator
  (`https://lightning.ai/api/v1`; verified with a live key on 2026-09-17).
  Frontier models behind one key; last-resort fallback. OpenAI reasoning-generation
  models (`openai/gpt-5*`, `gpt-6*`, `o*`) are sent `max_completion_tokens` instead
  of `max_tokens` (the gateway 500s otherwise).
- Both follow Together's rules: `*_API_KEY`, `*_BASE_URL`, `*_TIER{1,2,3}_MODELS`
  (no built-in model lists), `assertAsciiKey`, the C1 result flags, circuit breaker.

**Configurable provider chain:**
- `DUAL_RAIL_FINOPS_CHAIN` (comma-separated). **Default unchanged:**
  `together,openrouter`. Providers without a key are skipped and recorded in
  `attempts` as `{ provider, skipped: 'not-configured', envVar }`; unknown names
  throw `DUAL_RAIL_BAD_CHAIN`. New error codes `DUAL_RAIL_FINOPS_UNCONFIGURED`
  and `DUAL_RAIL_FINOPS_EXHAUSTED` (both carry `err.attempts`).
- New exports: `resolveFinopsChain`, `DEFAULT_FINOPS_CHAIN`,
  `isDeepInfraConfigured`, `isLightningConfigured`.

**Tool calling (passthrough):**
- `chatComplete({ tools, toolChoice })` — OpenAI function format, sent as-is by
  all four OpenAI-compatible adapters. `messages` may contain `role: 'tool'` with
  `tool_call_id` and assistant messages carrying `tool_calls`.
- Results gain `toolCalls` (`[{ id, name, arguments }]`, `arguments` always a
  string) and `message` (the raw assistant message, to append for the next turn).
- `finish_reason: 'tool_calls'` is never `truncated`; a tool-call-only reply
  (empty text) no longer triggers the short-reply escalation.
- Enterprise rail (Vertex) throws `DUAL_RAIL_TOOLS_UNSUPPORTED` for tools,
  `toolChoice`, or tool messages. It never re-routes to FinOps.

**Other:**
- Results gain `cachedTokens` (`usage.prompt_tokens_details.cached_tokens`;
  `null` when the provider does not report it — e.g. Lightning — which is not the
  same as zero hits).
- Together now shares one OpenAI-compatible loop (`adapters/openai-compat.mjs`)
  with DeepInfra and Lightning. Behavior changes: env is read at call time (not
  at import), `TOGETHER_BASE_URL` accepts a base (`…/v1`) or the full
  `…/chat/completions` URL, and 401/403 now fail fast with
  `DUAL_RAIL_KEY_REJECTED` instead of trying every remaining model.
- Policy gate unchanged: `internalContext: true` / `sensitivity: 'internal'`
  still never reach FinOps, with any chain and with tools.
- Smoke suite: 19 → 69 checks, all offline (mock `fetch`, `scripts/checks/`).
- `package.json` description no longer mentions NVIDIA NIM (retired 2026-09-07).

## 0.2.0 — 2026-08-20

**Policy fix (behavior change):**
- `sensitivity: 'internal'` now blocks an explicit `rail: 'finops'` with
  `DUAL_RAIL_INTERNAL_ON_FINOPS`, matching the README's rail table. Previously
  the explicit-rail branch ran first and silently allowed internal-sensitivity
  calls onto the cost rail. Naming the rail is no longer an opt-out.

**Fixes:**
- `isEnterpriseConfigured()` no longer accepts `GOOGLE_APPLICATION_CREDENTIALS`
  it could not actually use — it now mirrors `resolveAccessToken()`
  (`VERTEX_ACCESS_TOKEN` or mock), so "configured" means "will work".

**Docs / infra:**
- README rail table and layout updated to the 2026-08-13 reality: Together AI
  is the primary FinOps provider, OpenRouter the fallback.
- GitHub-install instructions (not on the npm registry yet).
- CI: GitHub Actions smoke on Node 20/22.
- Smoke suite: 8 → 10 checks.

## 0.1.0 — 2026-08-13

Initial public release: dual-rail `chatComplete` (FinOps × Enterprise),
Tri-Tier scheduling, circuit breaker, hard `internalContext` gate, offline
smoke suite, zero runtime dependencies.
