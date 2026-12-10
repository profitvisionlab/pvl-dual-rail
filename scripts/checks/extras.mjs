// 0.5.0：自 pvl-os 回補的 extras——GLM 防火牆（excludeModels）、task-aware 清單、
// translate／technical 任務、Vertex ADC 設定判定。全部離線，mock fetch。

import { withEnv, withFetch, completion } from './mock.mjs'
import { chatComplete, resetCircuitBreakers, GLM_MODEL_IDS, GLM_MODEL_ID, GLM_TOGETHER_MODEL_ID, listTierModels } from '../../src/index.mjs'
import { resolveTier } from '../../src/router.mjs'
import { isEnterpriseConfigured } from '../../src/adapters/enterprise.mjs'

const MSG = [{ role: 'user', content: 'hello there, please answer with a full sentence' }]
const LONG = 'This reply is long enough to pass the minimum reply length check.'

export async function runExtrasChecks(ok) {
  ok('GLM_MODEL_IDS 含 OpenRouter 與 Together 兩個 id',
    GLM_MODEL_IDS.length === 2 && GLM_MODEL_IDS.includes(GLM_MODEL_ID) && GLM_MODEL_IDS.includes(GLM_TOGETHER_MODEL_ID),
    GLM_MODEL_IDS.join(','))

  ok('task translate → tier 2', resolveTier({ task: 'translate' }) === 2)
  ok('task technical → tier 3', resolveTier({ task: 'technical' }) === 3)

  // GLM 防火牆：tier 清單第一顆是 GLM，excludeModels 之後只會打第二顆
  {
    resetCircuitBreakers()
    const { calls, result, error } = await withEnv({ TOGETHER_API_KEY: 'k', TOGETHER_TIER1_MODELS: `${GLM_TOGETHER_MODEL_ID},m-ok` }, () =>
      withFetch(() => ({ body: completion({ content: LONG }) }), () =>
        chatComplete({ messages: MSG, tier: 1, escalate: false, excludeModels: GLM_MODEL_IDS })))
    ok('excludeModels：GLM 不會被送出', !error && calls.length >= 1 && calls.every((c) => c.body.model !== GLM_TOGETHER_MODEL_ID) && result.model === 'm-ok',
      error?.message || calls.map((c) => c.body.model).join(','))
  }
  // 沒給 excludeModels 時行為不變：第一顆照打
  {
    resetCircuitBreakers()
    const { calls } = await withEnv({ TOGETHER_API_KEY: 'k', TOGETHER_TIER1_MODELS: `${GLM_TOGETHER_MODEL_ID},m-ok` }, () =>
      withFetch(() => ({ body: completion({ content: LONG }) }), () =>
        chatComplete({ messages: MSG, tier: 1, escalate: false })))
    ok('未傳 excludeModels：清單順序不變', calls[0]?.body?.model === GLM_TOGETHER_MODEL_ID, calls[0]?.body?.model)
  }
  resetCircuitBreakers()

  // task-aware：tier3 + code 把 Fable 5 移到最前（新載入模組以讀到測試 env）
  {
    const saved = process.env.OPENROUTER_TIER3_MODELS
    process.env.OPENROUTER_TIER3_MODELS = 'anthropic/claude-sonnet-5,anthropic/claude-fable-5,openai/gpt-4o'
    try {
      const { listFinopsModels, FABLE5_MODEL_ID } = await import('../../src/adapters/openrouter.mjs?extras-code')
      ok('listFinopsModels(3, code) 把 Fable 5 放最前', listFinopsModels(3, 'code')[0] === FABLE5_MODEL_ID)
      ok('listFinopsModels(3, analysis) 維持設定順序', listFinopsModels(3, 'analysis')[0] === 'anthropic/claude-sonnet-5')
      ok('listFinopsModels(2, code) 不受影響', !listFinopsModels(2, 'code').includes(FABLE5_MODEL_ID) || listFinopsModels(2, 'code')[0] !== FABLE5_MODEL_ID)
    } finally {
      if (saved === undefined) delete process.env.OPENROUTER_TIER3_MODELS
      else process.env.OPENROUTER_TIER3_MODELS = saved
    }
  }

  // listTierModels：finops 取 chain 中第一家有設定的供應商
  {
    const r = await withEnv({ TOGETHER_API_KEY: 'k', TOGETHER_TIER2_MODELS: 't2a,t2b' }, async () => listTierModels(2, 'finops', 'draft'))
    ok('listTierModels：Together 有設定時回 Together 清單', Array.isArray(r) && r.join(',') === 't2a,t2b', JSON.stringify(r))
  }

  // Vertex ADC：GOOGLE_APPLICATION_CREDENTIALS 算有設定；只有 project 不算
  {
    const keys = ['ENTERPRISE_ADAPTER', 'VERTEX_PROJECT_ID', 'VERTEX_ACCESS_TOKEN', 'GOOGLE_APPLICATION_CREDENTIALS']
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
    try {
      for (const k of keys) delete process.env[k]
      process.env.VERTEX_PROJECT_ID = 'p'
      const without = isEnterpriseConfigured()
      process.env.GOOGLE_APPLICATION_CREDENTIALS = '/tmp/none.json'
      const withAdc = isEnterpriseConfigured()
      ok('enterprise：只有 VERTEX_PROJECT_ID 不算設定', without === false)
      ok('enterprise：VERTEX_PROJECT_ID + GOOGLE_APPLICATION_CREDENTIALS 算設定（ADC）', withAdc === true)
    } finally {
      for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
    }
  }
}
