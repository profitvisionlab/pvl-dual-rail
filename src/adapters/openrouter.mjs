// FinOps rail adapter — OpenRouter Tri-Tier (cost path).
// Must never receive internalContext payloads (enforced by policy before call).

import { envList, envInt, assertAsciiKey, finishFlags } from '../env.mjs'
import { toolFields, normalizeToolCalls, cachedTokensOf, reasoningOf } from './openai-compat.mjs'

const PROVIDER_ORDER_REALTIME = envList(
  'OPENROUTER_PROVIDER_ORDER',
  '',
)
const PROVIDER_ORDER_BATCH = envList(
  'OPENROUTER_PROVIDER_ORDER_BATCH',
  '',
)
// Optional only — default bf16/fp16 filters out Claude/GPT (404).
const PROVIDER_QUANTIZATIONS = process.env.OPENROUTER_QUANTIZATIONS
  ? envList('OPENROUTER_QUANTIZATIONS')
  : null
const DATA_COLLECTION = process.env.OPENROUTER_DATA_COLLECTION || 'deny'
const MAX_RETRIES = envInt('OPENROUTER_MAX_RETRIES', 3)
const BACKOFF_BASE_MS = envInt('OPENROUTER_BACKOFF_BASE_MS', 100)
const REQUEST_TIMEOUT_MS = envInt('OPENROUTER_TIMEOUT_MS', 45_000)

// GLM-5.2 (Zhipu/Z.ai) — routine translation/long-form-draft specialist (2026-08-01
// task-routing decision, from pvl-os). Chinese-origin: TWB2B/CHYP translation only.
// Not in any default list here; callers that must never reach it (PVL editorial/RAG)
// pass `excludeModels: GLM_MODEL_IDS` to chatComplete() so the firewall holds even
// when an operator adds it via OPENROUTER_TIER*_MODELS.
export const GLM_MODEL_ID = process.env.OPENROUTER_GLM_MODEL || 'z-ai/glm-5.2'

// Fable 5 — high-compute/code-architecture specialist. When it is in the tier-3 list,
// listFinopsModels(3, 'code') moves it to the front; other tier-3 tasks keep the
// configured order (2026-08-01 decision, from pvl-os).
export const FABLE5_MODEL_ID = process.env.OPENROUTER_FABLE5_MODEL || 'anthropic/claude-fable-5'

export const FINOPS_TIERS = {
  1: {
    name: 'light',
    models: envList(
      'OPENROUTER_TIER1_MODELS',
      [
        ...envList(
          'OPENROUTER_FREE_MODELS',
          '',
        ),
        'google/gemini-2.5-flash',
        '',
      ].join(','),
    ),
  },
  2: {
    name: 'standard',
    models: envList(
      'OPENROUTER_TIER2_MODELS',
      'anthropic/claude-3.5-haiku,openai/gpt-4o-mini',
    ),
  },
  3: {
    name: 'flagship',
    models: envList(
      'OPENROUTER_TIER3_MODELS',
      process.env.OPENROUTER_PAID_MODEL
        ? `${process.env.OPENROUTER_PAID_MODEL},openai/gpt-4o`
        : 'anthropic/claude-sonnet-4.5,openai/gpt-4o',
    ),
  },
}

/**
 * @param {1|2|3} tier
 * @param {string} [task] - tier 3 + task 'code' moves FABLE5_MODEL_ID to the front
 *   when it is in the list (0.5.0, from pvl-os); otherwise the configured order.
 */
export function listFinopsModels(tier, task) {
  const base = FINOPS_TIERS[tier]?.models?.slice() || []
  if (tier === 3 && task === 'code' && base.includes(FABLE5_MODEL_ID)) {
    return [FABLE5_MODEL_ID, ...base.filter((m) => m !== FABLE5_MODEL_ID)]
  }
  return base
}

export function finopsTierName(tier) {
  return FINOPS_TIERS[tier]?.name || `tier-${tier}`
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function providerPrefs(mode) {
  const prefs = {
    sort: mode === 'batch' ? 'price' : 'latency',
    order: mode === 'batch' ? PROVIDER_ORDER_BATCH : PROVIDER_ORDER_REALTIME,
    data_collection: DATA_COLLECTION,
  }
  if (PROVIDER_QUANTIZATIONS?.length) prefs.quantizations = PROVIDER_QUANTIZATIONS
  return prefs
}

function isRetryableStatus(status) {
  return status === 429 || status === 408 || status >= 500
}

function normalizeSystem(system) {
  if (system == null) return null
  if (typeof system === 'string') return system
  if (Array.isArray(system)) return system
  return String(system)
}

export function isFinopsConfigured() {
  return Boolean(process.env.OPENROUTER_API_KEY)
}

/**
 * One OpenRouter completion with native multi-model fallback + provider triage.
 */
export async function callOpenRouter({
  models,
  system,
  messages,
  maxTokens,
  json = false,
  mode = 'realtime',
  tools,
  toolChoice,
}) {
  const key = assertAsciiKey('OPENROUTER_API_KEY', process.env.OPENROUTER_API_KEY)

  const sys = normalizeSystem(system)
  const msgPayload = []
  if (sys != null) msgPayload.push({ role: 'system', content: sys })
  msgPayload.push(...messages)

  const body = {
    models,
    route: 'fallback',
    max_tokens: maxTokens,
    messages: msgPayload,
    provider: providerPrefs(mode),
  }
  if (models.length === 1) body.model = models[0]
  if (json) body.response_format = { type: 'json_object' }
  Object.assign(body, toolFields({ tools, toolChoice }))

  let lastErr
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (attempt > 0) await sleep(2 ** (attempt - 1) * BACKOFF_BASE_MS)
    try {
      const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
          'HTTP-Referer': 'https://github.com/profitvisionlab/pvl-dual-rail',
          'X-Title': 'PVL.AI Dual-Rail',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      if (!resp.ok) {
        const errBody = await resp.text().catch(() => '')
        const err = new Error(
          `OpenRouter [${models[0]}${models.length > 1 ? `+${models.length - 1}` : ''}] HTTP ${resp.status}: ${errBody.slice(0, 300)}`,
        )
        err.status = resp.status
        if (isRetryableStatus(resp.status) && attempt < MAX_RETRIES) {
          lastErr = err
          continue
        }
        throw err
      }
      const data = await resp.json()
      const choice = data.choices?.[0]
      const text = typeof choice?.message?.content === 'string' ? choice.message.content.trim() : ''
      const toolCalls = normalizeToolCalls(choice?.message)
      return {
        text,
        model: data.model || models[0],
        usage: data.usage || null,
        cachedTokens: cachedTokensOf(data.usage),
        providerSlug: data.provider || null,
        toolCalls,
        message: choice?.message ?? null,
        ...finishFlags(choice?.finish_reason, { hasContent: text.length > 0 || toolCalls.length > 0, hasReasoning: Boolean(reasoningOf(choice?.message)) }),
      }
    } catch (e) {
      lastErr = e
      const status = e.status
      const abort = e.name === 'TimeoutError' || e.name === 'AbortError'
      if ((abort || isRetryableStatus(status) || !status) && attempt < MAX_RETRIES) continue
      throw e
    }
  }
  throw lastErr || new Error('OpenRouter request failed')
}
