const catalog = new Map([
  ['anthropic', {
    base: 'https://api.anthropic.com/v1',
    tiers: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5'],
    additional: ['claude-opus-5-5'],
  }],
  ['openai', {
    base: 'https://api.openai.com/v1',
    tiers: ['gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra'],
    additional: ['gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-6-luna', 'gpt-6-sol', 'gpt-6-astra'],
  }],
  ['vertex', { tiers: ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.8-flash'] }],
])

function denied(code, message) {
  throw Object.assign(new Error(message), { code, fatal: true })
}

export function providerBase(provider, override) {
  const base = catalog.get(provider)?.base
  if (!base || (override && override.replace(/\/+$/, '') !== base)) {
    denied('DUAL_RAIL_BAD_ENDPOINT', 'Provider endpoint is not approved')
  }
  return base
}

export function approvedModels(provider, models) {
  const policy = catalog.get(provider)
  const selected = Array.isArray(models) ? [...models] : []
  if (!policy || !selected.length || (provider !== 'vertex' && selected.length !== 1) ||
      !selected.every(id => policy.tiers.includes(id) || policy.additional?.includes(id))) {
    denied('DUAL_RAIL_BAD_MODEL', 'Invalid model selection for this provider')
  }
  return selected
}

export function tierModels(provider, tier) {
  return approvedModels(provider, [catalog.get(provider)?.tiers[tier - 1]])
}

export function verifiedModel(provider, requested, actual) {
  approvedModels(provider, [requested])
  if (actual === requested) return actual
  denied('DUAL_RAIL_MODEL_MISMATCH', 'Provider returned a missing or unexpected model identifier')
}
