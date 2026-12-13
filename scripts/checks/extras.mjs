import { finopsAllowed } from '../../src/policy.mjs'
import { withEnv, withFetch, completion, LONG } from './mock.mjs'
import { chatComplete, isEnterpriseConfigured, listTierModels, resolveTier } from '../../src/index.mjs'
import { callTogether } from '../../src/adapters/together.mjs'

const messages = [{ role: 'user', content: 'hello' }]
const publicRequest = { sensitivity: 'public', messages, tier: 1 }
const accepted = ['openai/gpt-oss-20b', 'google/gemma-4-31B-it', 'nvidia/nemotron-3-ultra-550b-a55b']
const env = {
  TOGETHER_API_KEY: 'test',
  TOGETHER_TIER1_MODELS: 'deepseek-ai/DeepSeek-V4-Flash-0731,openai/gpt-oss-20b',
  TOGETHER_TIER2_MODELS: 'zai-org/GLM-5.2,google/gemma-4-31B-it',
  TOGETHER_TIER3_MODELS: 'Qwen/Qwen3,nvidia/nemotron-3-ultra-550b-a55b',
}
const success = () => ({ body: completion({ content: LONG }) })

export async function runExtrasChecks(ok) {
  ok('translate starts at T2', resolveTier({ task: 'translate' }) === 2)
  ok('technical starts at T3', resolveTier({ task: 'technical' }) === 3)
  for (const bad of [
    { sensitivity: undefined }, { sensitivity: 'confidential' }, { sensitivity: null }, { sensitivity: '' },
    { internalContext: 'true' }, { rail: 'openrouter' }, { rail: 'unknown' },
  ]) {
    const args = { ...publicRequest, ...bad }
    const { calls, error } = await withEnv(env, () => withFetch(success, () => chatComplete(args)))
    ok('invalid policy stops before request ' + JSON.stringify(bad), !finopsAllowed(args) && !!error && !calls.length)
  }
  for (const overrides of [
    { DUAL_RAIL_FINOPS_CHAIN: 'together,OpenRouter', OPENROUTER_API_KEY: 'test' },
    { DUAL_RAIL_FINOPS_CHAIN: 'constructor' },
    { TOGETHER_BASE_URL: 'https://openrouter.ai/api/v1' },
    { DUAL_RAIL_FORCE_TIER: '3', TOGETHER_TIER3_MODELS: 'deepseek-ai/DeepSeek-V4-Pro-0813' },
  ]) {
    const { calls, error } = await withEnv({ ...env, ...overrides }, () => withFetch(success, () => chatComplete(publicRequest)))
    ok('invalid route has no outbound request ' + Object.keys(overrides)[0], !!error && !calls.length)
  }
  for (const [i, expected] of accepted.entries()) {
    const tier = i + 1
    const { calls, result } = await withEnv(env, () => withFetch(success, () => chatComplete({ ...publicRequest, tier })))
    ok('old tier list filters unapproved models ' + tier, calls.length === 1 && calls[0].body.model === expected && result?.model === expected)
    ok('listed tier matches permitted route ' + tier, (await withEnv(env, () => listTierModels(tier))).join() === expected)
  }
  {
    const { calls, result } = await withEnv(env, () => withFetch(success, () =>
      chatComplete({ ...publicRequest, excludeModels: [accepted[0]] })))
    ok('exclusions still narrow policy on escalation', calls.length === 1 && result?.model === accepted[1])
  }
  {
    const { calls, error } = await withEnv(env, () => withFetch(success, () =>
      callTogether({ models: ['openai/gpt-oss-20b/unknown', 'zai-org/GLM-5.2'], messages })))
    ok('direct adapter enforces approved identifiers', !calls.length && error?.code === 'DUAL_RAIL_BAD_MODEL')
  }
  for (const model of ['other/model', accepted[2], null]) {
    const { calls, error } = await withEnv(env, () => withFetch(() =>
      ({ body: { ...completion({ content: LONG }), model } }), () => chatComplete(publicRequest)))
    ok('mismatched or absent model blocks retries ' + model, calls.length === 1 && error?.code === 'DUAL_RAIL_MODEL_MISMATCH')
  }
  {
    const { calls, result } = await withEnv({
      DUAL_RAIL_FINOPS_CHAIN: 'openai', OPENAI_API_KEY: 'test', OPENAI_TIER1_MODELS: 'gpt-6-astra',
    }, () => withFetch(() => ({ body: {
      model: 'gpt-6-astra-2026-12-01', status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: LONG }] }],
    } }), () => chatComplete(publicRequest)))
    ok('dated response preserves requested and returned identifiers', calls.length === 1 &&
      result?.model === 'gpt-6-astra-2026-12-01' && result?.requestedModel === 'gpt-6-astra')
  }
  const vertex = { ...env, ENTERPRISE_ADAPTER: 'vertex', VERTEX_LOCATION: 'global', VERTEX_PROJECT_ID: 'test' }
  ok('Vertex managed ADC needs no token file', await withEnv(vertex, () => isEnterpriseConfigured()))
  ok('Vertex requires explicit location', !(await withEnv({ ...vertex, VERTEX_LOCATION: undefined }, () => isEnterpriseConfigured())))
  const internal = { messages, sensitivity: 'internal', escalate: false }
  for (const vars of [
    { K_SERVICE: 'test', ENTERPRISE_ADAPTER: 'mock' },
    { CLOUD_RUN_JOB: 'test', ENTERPRISE_ADAPTER: 'mock' },
    { VERTEX_LOCATION: 'bad.example/' }, { VERTEX_TIER1_MODELS: 'not-approved' },
  ]) {
    const { calls, error } = await withEnv({ ...vertex, VERTEX_ACCESS_TOKEN: 'test', ...vars }, () =>
      withFetch(success, () => chatComplete(internal)))
    ok('invalid Vertex configuration stops before request ' + Object.keys(vars)[0], !!error && !calls.length)
  }
  for (const [i, modelVersion] of ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.8-flash'].entries()) {
    const { calls, result } = await withEnv({ ...vertex, VERTEX_ACCESS_TOKEN: 'test' }, () =>
      withFetch(() => ({ body: { modelVersion, candidates: [{ content: { parts: [{ text: LONG }] }, finishReason: 'STOP' }] } }),
        () => chatComplete({ ...internal, tier: i + 1 })))
    ok('explicit global Vertex tier ' + (i + 1), calls.length === 1 && result?.model === modelVersion &&
      calls[0].url === `https://aiplatform.googleapis.com/v1/projects/test/locations/global/publishers/google/models/${modelVersion}:generateContent`)
  }
  const { calls, error } = await withEnv({ ...vertex, VERTEX_LOCATION: 'us', VERTEX_ACCESS_TOKEN: 'test' }, () =>
    withFetch(() => ({ status: 403 }), () => chatComplete(internal)))
  ok('Vertex failure stays in region and tier', !!error && calls.length === 1 && calls[0].url.startsWith('https://us-aiplatform.googleapis.com/'))
}
