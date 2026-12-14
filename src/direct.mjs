import { assertAsciiKey, envInt, finishFlags } from './env.mjs'
import { providerBase, approvedModels, verifiedModel } from './models.mjs'
import { resolveRail } from './policy.mjs'

export const tierName = tier => ['light', 'standard', 'flagship'][tier - 1] || `tier${tier}`

// Low-level callers classify public inputs upstream. Explicit labels must still pass policy.
export async function directRequest(provider, options, buildBody) {
  const { sensitivity = 'public', internalContext, rail = 'finops', models } = options
  if (resolveRail({ sensitivity, internalContext, rail }).rail !== 'finops') {
    throw Object.assign(new Error('Enterprise data cannot use a direct public adapter'), { code: 'DUAL_RAIL_INTERNAL_ON_FINOPS' })
  }
  const [model] = approvedModels(provider, models)
  const prefix = provider.toUpperCase()
  const keyName = prefix + '_API_KEY'
  const { apiKey = process.env[keyName], ...request } = options
  const key = assertAsciiKey(keyName, apiKey)
  const base = providerBase(provider, process.env[prefix + '_BASE_URL'])
  const anthropic = provider === 'anthropic'
  const api = anthropic ? 'messages' : 'responses'
  const auth = anthropic
    ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
    : { Authorization: `Bearer ${key}` }
  const body = JSON.stringify(buildBody({ ...request, model }))
  const signal = AbortSignal.timeout(envInt(prefix + '_TIMEOUT_MS', 45_000))
  try {
    const res = await fetch(`${base}/${api}`, {
      method: 'POST', redirect: 'error', signal, body,
      headers: { ...auth, 'Content-Type': 'application/json' },
    })
    if (!res.ok) {
      const fatal = res.status === 401 || res.status === 403
      const code = fatal ? 'DUAL_RAIL_KEY_REJECTED' : 'DUAL_RAIL_HTTP_ERROR'
      throw Object.assign(new Error(`${provider} HTTP ${res.status} on ${model}`), {
        code, fatal, status: res.status, mayHaveBilled: res.status >= 500,
      })
    }
    const data = await res.json()
    verifiedModel(provider, model, data?.model)
    return { data, identity: { model, requestedModel: model, provider, providerSlug: provider, api } }
  } catch (error) {
    error.mayHaveBilled ??= true
    throw error
  }
}

export function directResult(identity, parsed, json) {
  const { text, toolCalls, finishReason, hasReasoning, usage } = parsed
  const hasContent = Boolean(text.trim() || toolCalls.length)
  const flags = finishFlags(finishReason, { hasContent, hasReasoning })
  let code
  if (flags.reasoningExhausted) code = 'DUAL_RAIL_REASONING_EXHAUSTED'
  else if (!hasContent) code = 'DUAL_RAIL_EMPTY_CONTENT'
  else if (flags.truncated && json) code = 'DUAL_RAIL_TRUNCATED_JSON'
  else if (flags.truncated && toolCalls.length) code = 'DUAL_RAIL_TRUNCATED_TOOL'
  else if (json && !toolCalls.length) {
    try { JSON.parse(text) } catch { code = 'DUAL_RAIL_INVALID_JSON' }
  }
  if (code) throw Object.assign(new Error(`${code} on ${identity.model}`), { code, usage, mayHaveBilled: true })
  return {
    ...identity, ...flags, text, toolCalls, usage,
    message: parsed.message,
    cachedTokens: usage?.prompt_tokens_details?.cached_tokens ?? null,
    ...(parsed.reasoning ? { reasoning: parsed.reasoning } : {}),
  }
}
