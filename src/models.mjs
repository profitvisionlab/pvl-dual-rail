const oss = ['openai/gpt-oss-20b', 'openai/gpt-oss-120b']
const gemini = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.8-flash']
const gpt = [
  'gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-6-luna', 'gpt-6-sol', 'gpt-6-astra',
  'gpt-6.1-terra', 'gpt-6.2-sol',
]
const gatewayGPT = gpt.map(id => 'openai/' + id)
const catalog = new Map([
  ['together', { base: 'https://api.together.xyz/v1', models: ['openai/gpt-oss-20b', 'google/gemma-4-31B-it', 'nvidia/nemotron-3-ultra-550b-a55b'] }],
  ['deepinfra', { base: 'https://api.deepinfra.com/v1/openai', models: [...oss, ...gatewayGPT] }],
  ['lightning', {
    base: 'https://lightning.ai/api/v1',
    models: [...oss, ...gatewayGPT, ...gemini.map(id => 'google/' + id), 'anthropic/claude-sonnet-5-5'],
  }],
  ['openai', { base: 'https://api.openai.com/v1', models: gpt }],
  ['vertex', { models: gemini }],
])

function denied(code, message) {
  throw Object.assign(new Error(message), { code, fatal: true })
}

export function providerBase(provider, override) {
  const base = catalog.get(provider)?.base
  if (!base || (override && ![base, base + '/chat/completions'].includes(override.replace(/\/+$/, '')))) {
    denied('DUAL_RAIL_BAD_ENDPOINT', 'Provider endpoint is not approved')
  }
  return base
}

export function approvedModels(provider, models) {
  const allowed = catalog.get(provider)?.models
  const approved = Array.isArray(models) ? models.filter(id => allowed?.includes(id)) : []
  if (!approved.length) denied('DUAL_RAIL_BAD_MODEL', 'No approved model for this provider')
  return approved
}

export function verifiedModel(provider, requested, actual) {
  const base = provider === 'lightning' ? requested.replace(/^(openai|google|anthropic)\//, '') : requested
  if (actual === requested || actual === base) return actual
  if (typeof actual === 'string' && (provider === 'openai' || provider === 'lightning') &&
      actual.startsWith(base) && /^-\d{4}-\d{2}-\d{2}$/.test(actual.slice(base.length))) return actual
  denied('DUAL_RAIL_MODEL_MISMATCH', 'Provider returned a missing or unexpected model identifier')
}
