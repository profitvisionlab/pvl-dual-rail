import { finopsAllowed } from '../../src/policy.mjs'
import { withEnv, withFetch, LONG } from './mock.mjs'
import { chatComplete, isEnterpriseConfigured, listTierModels, resolveTier } from '../../src/index.mjs'

const messages = [{ role: 'user', content: 'hello' }]
const publicRequest = { sensitivity: 'public', messages, tier: 1 }
const accepted = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5']
const env = {
  ANTHROPIC_API_KEY: 'test',
  OPENAI_API_KEY: 'test',
  DUAL_RAIL_FORCE_TIER: '3',
  DUAL_RAIL_FINOPS_CHAIN: 'openai',
  ANTHROPIC_TIER1_MODELS: 'invalid',
}
const success = ({ body }) => ({ body: {
  model: body.model, content: [{ type: 'text', text: LONG }], stop_reason: 'end_turn',
} })

export async function runExtrasChecks(ok) {
  ok('translate starts at T2', resolveTier({ task: 'translate' }) === 2)
  ok('technical starts at T3', resolveTier({ task: 'technical' }) === 3)
  for (const bad of [
    { sensitivity: undefined }, { sensitivity: 'confidential' }, { sensitivity: null }, { sensitivity: '' },
    { internalContext: 'true' }, { rail: 'unknown' },
  ]) {
    const args = { ...publicRequest, ...bad }
    const { calls, error } = await withEnv(env, () => withFetch(success, () => chatComplete(args)))
    ok('invalid policy stops before request ' + JSON.stringify(bad), !finopsAllowed(args) && !!error && !calls.length)
  }
  for (const [i, expected] of accepted.entries()) {
    const tier = i + 1
    const { calls, result } = await withEnv(env, () => withFetch(success, () => chatComplete({ ...publicRequest, tier })))
    ok('local configuration cannot override public tier ' + tier, calls.length === 1 && calls[0].body.model === expected && result?.model === expected)
    ok('listed tier matches permitted route ' + tier, (await withEnv(env, () => listTierModels(tier))).join() === expected)
  }
  {
    const { calls, error } = await withEnv(env, () => withFetch(success, () =>
      chatComplete({ ...publicRequest, excludeModels: [accepted[0]] })))
    ok('exclusion cannot trigger a substitution', !calls.length && !!error)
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
