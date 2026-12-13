# Dual-rail LLM routing

Use `chatComplete` to route messages by data classification. Node.js 20 or newer, ESM, no required runtime dependencies.

| Data classification | Destination |
| --- | --- |
| `public` or `published` | Anthropic Messages |
| `internal`, `internalContext: true`, or explicit `rail: 'enterprise'` | Vertex AI Gemini |

The [policy gate](./src/policy.mjs) requires a classification unless the request already requires enterprise routing. Explicit `rail: 'finops'` with internal content throws `DUAL_RAIL_INTERNAL_ON_FINOPS`. Unknown labels stop the request.

## Public routing in 0.7.0

Public tiers and destinations live in the [central catalog](./src/models.mjs). Site-specific chains and forced tiers cannot change the selected public route. A failure, short reply or excluded model never causes a second public request. This keeps independent reviewers on their intended providers and avoids unobserved repeat charges.

| Tier | Example tasks | Anthropic Messages | Explicit OpenAI Responses |
| --- | --- | --- | --- |
| 1 | classify, extract | `claude-haiku-5-5` | `gpt-6.1-terra` |
| 2 | draft, translate | `claude-sonnet-5-5` | `gpt-6.2-sol` |
| 3 | analysis, technical | `claude-opus-5` | `gpt-6.3-astra` |

The [router](./src/router.mjs) chooses an explicit tier first, then a known task, then context size. The default is tier 1. Set `ANTHROPIC_API_KEY` for public routing and `OPENAI_API_KEY` for explicit OpenAI calls. See [.env.example](./.env.example) for timeouts and enterprise settings.

```js
import { chatComplete, callOpenAI } from 'pvl-dual-rail'

const messages = [{ role: 'user', content: 'Summarize this published notice.' }]
const draft = await chatComplete({ sensitivity: 'published', messages, task: 'draft' })
const review = await callOpenAI({
  models: ['gpt-6.3-astra'],
  sensitivity: 'published',
  messages: [{ role: 'user', content: 'Review the following public summary.\n' + draft.text }],
  maxTokens: 1200,
})
```

The low-level `callAnthropic` and `callOpenAI` APIs accept a single approved ID in `models`. They assume the caller has already classified the content as public and reject explicit internal labels. Use `chatComplete` when classification is needed. The direct adapters pin the destination, disable redirects and require the exact requested ID in the response. Provider errors contain the HTTP status without the response body.

## Results and tools

- Read `text`, `model`, `requestedModel`, `providerSlug`, `api`, `usage`, `cachedTokens`, `finishReason`, and `truncated`. The router adds `rail`, `railReason`, `tier`, and `attempts`.
- Anthropic usage retains native counters. Normalized `prompt_tokens` includes input, cache creation and cache reads. Missing cache counters return `null`. OpenAI usage retains native counters in `usage.responses`.
- `json: true` adds a JSON instruction for Anthropic and requests JSON object mode for OpenAI. Both direct adapters reject invalid or truncated JSON. Tool-only replies are handled separately.
- Pass chat-shaped `tools` and `toolChoice`. Check each `toolCalls` entry before executing it. For the next turn, append the returned assistant `message` and one `{ role: 'tool', tool_call_id: id, content: resultText }` per call. Enterprise requests with tools throw `DUAL_RAIL_TOOLS_UNSUPPORTED`.
- `buildCachedSystem(staticPrefix, dynamicTail)` preserves an ephemeral cache marker for Anthropic. OpenAI receives flattened instructions and `store: false`.

## Vertex Gemini

Set `VERTEX_PROJECT_ID` and `VERTEX_LOCATION` explicitly. Install the optional
`google-auth-library` peer for Application Default Credentials. On Cloud Run the
attached service identity needs Vertex AI access. `isEnterpriseConfigured()`
checks configuration only. It does not contact Google or verify IAM.

The three defaults are `gemini-3.5-flash-lite`, `gemini-3.5-flash`, and
`gemini-3.8-flash`. Check the [Google model lifecycle](https://docs.cloud.google.com/gemini/platform/models/model-versions)
and region availability for each tier before rollout. `global` uses the global
endpoint without a regional processing guarantee. A configured regional endpoint
never falls back to the global endpoint. Cloud Run services and jobs reject
`ENTERPRISE_ADAPTER=mock`.

## Offline verification

Run `npm test` for policy checks, simulated requests and tool round trips. No keys or live API calls are required. Offline checks do not establish model availability or account permissions.

## License

[MIT](./LICENSE)
