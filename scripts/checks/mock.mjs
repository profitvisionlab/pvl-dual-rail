// 離線測試輔助：暫時替換 env 與 globalThis.fetch，結束後原樣還原。
// 不打網路、不需要真金鑰；就算本機 .env 有真金鑰，測試期間也會被清掉。

const PROVIDER_ENV = [
  'VERTEX_PROJECT_ID', 'VERTEX_LOCATION', 'VERTEX_ACCESS_TOKEN', 'GOOGLE_APPLICATION_CREDENTIALS',
  'VERTEX_TIER1_MODELS', 'VERTEX_TIER2_MODELS', 'VERTEX_TIER3_MODELS',
  'DUAL_RAIL_FINOPS_CHAIN', 'DUAL_RAIL_FORCE_TIER',
  'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL',
  'ANTHROPIC_TIMEOUT_MS', 'OPENAI_TIMEOUT_MS',
]

export async function withEnv(vars, fn) {
  const keys = new Set([...PROVIDER_ENV, ...Object.keys(vars)])
  const saved = {}
  for (const k of keys) { saved[k] = process.env[k]; delete process.env[k] }
  for (const [k, v] of Object.entries(vars)) if (v !== undefined) process.env[k] = v
  try { return await fn() } finally {
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
  }
}

/**
 * 以 handler 取代 fetch。handler(call) 回 { status, body }；call = { url, headers, body(已 parse), n }。
 * 回傳 { calls, result }，calls 記錄每一次請求。
 */
export async function withFetch(handler, fn) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    const call = { redirect: init.redirect, method: init.method, url: String(url), headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null, n: calls.length + 1 }
    calls.push(call)
    const { status = 200, body = {} } = (await handler(call)) || {}
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status, headers: { 'Content-Type': 'application/json' },
    })
  }
  try {
    const result = await fn()
    return { calls, result }
  } catch (error) {
    return { calls, error }
  } finally {
    globalThis.fetch = original
  }
}

export const LONG = 'This reply is intentionally longer than forty characters to pass.'
