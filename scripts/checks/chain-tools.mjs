import { withEnv, withFetch } from './mock.mjs'
import { buildCachedSystem, chatComplete, resetCircuitBreakers, resolveFinopsChain } from '../../src/index.mjs'

const messages = [{ role: 'user', content: 'ping' }]
const tools = [{ type: 'function', function: { name: 'hours', parameters: { type: 'object', properties: {} } } }]
const choice = { type: 'function', function: { name: 'hours' } }
const usage = { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 5, cache_creation_input_tokens: 3 }
const model = 'claude-haiku-5-5'
const env = { ANTHROPIC_API_KEY: 'test', OPENAI_API_KEY: 'test' }
const success = { model, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage }
const run = (args = {}, body = success, vars = env) => withEnv(vars, () =>
  withFetch(() => ({ body }), () => chatComplete({ sensitivity: 'public', messages, ...args })))

export async function runChainToolChecks(ok) {
  ok('single public provider', resolveFinopsChain().join() === 'anthropic')
  const missing = await run({}, success, { OPENAI_API_KEY: 'test' })
  ok('missing public key never uses other direct adapter', !missing.calls.length && missing.error?.code === 'DUAL_RAIL_FINOPS_UNCONFIGURED')
  for (const status of [429, 503]) {
    const blocked = await withEnv(env, () => withFetch(() => ({ status }), () =>
      chatComplete({ sensitivity: 'public', messages, escalate: true })))
    ok('HTTP ' + status + ' cannot switch public tier or provider', blocked.error?.status === status &&
      blocked.calls.length === 1 && blocked.calls[0].body.model === model)
  }
  const { calls, result } = await run({ system: buildCachedSystem('static', 'dynamic'), maxTokens: 320, toolChoice: 'auto' })
  const req = calls[0]
  ok('Messages API pinned POST', calls.length === 1 && req.url === 'https://api.anthropic.com/v1/messages' &&
    req.method === 'POST' && req.headers['x-api-key'] === 'test' && req.headers['anthropic-version'] === '2023-06-01')
  ok('cached prefix and dynamic tail', req.body.system[0].cache_control.type === 'ephemeral' && req.body.system[1].text === 'dynamic')
  ok('token limit and absent tool fields', req.body.max_tokens === 320 && !req.body.tools && !req.body.tool_choice)
  ok('short reply stops on chosen model', result?.text === 'ok' && result.model === model && result.requestedModel === model &&
    result.providerSlug === 'anthropic' && result.api === 'messages' && result.message.content === 'ok')
  ok('cache usage counted once and native tokens retained', result?.usage.input_tokens === 10 && result.usage.output_tokens === 2 &&
    result.usage.prompt_tokens === 18 && result.cachedTokens === 5 && result.usage.total_tokens === 20)
  const first = await run({ tools, toolChoice: choice }, {
    model, stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'hours', id: 'call_1', input: { id: 7 } }],
  })
  const firstBody = first.calls[0].body
  ok('tools mapped to Messages API', firstBody.tools[0].input_schema.type === 'object' &&
    firstBody.tool_choice.type === 'tool' && firstBody.tool_choice.name === 'hours')
  ok('tool-only reply normalized', first.result?.toolCalls[0].arguments === '{"id":7}' &&
    first.result.finishReason === 'tool_calls' && !first.result.truncated && first.result.cachedTokens === null)
  const round = [...messages, first.result.message, { role: 'tool', tool_call_id: 'call_1', content: '7am' }]
  const second = await run({ messages: round, tools, toolChoice: 'required' })
  const sent = second.calls[0].body
  ok('tool result round trip', sent.tool_choice.type === 'any' && sent.messages[1].content[0].input.id === 7 &&
    sent.messages[2].role === 'user' && sent.messages[2].content[0].tool_use_id === 'call_1')
  for (const [args, code] of [
    [{ internalContext: true, tools }, 'DUAL_RAIL_TOOLS_UNSUPPORTED'],
    [{ rail: 'enterprise', messages: round }, 'DUAL_RAIL_TOOLS_UNSUPPORTED'],
    [{ rail: 'finops', sensitivity: 'internal', tools }, 'DUAL_RAIL_INTERNAL_ON_FINOPS'],
  ]) {
    const blocked = await run(args)
    ok('internal tools stay off public rail ' + code, !blocked.calls.length && blocked.error?.code === code)
  }
  const valid = await run({ json: true }, { ...success, content: [{ type: 'text', text: '{"ok":true}' }] })
  ok('JSON instruction and valid response', valid.result?.text === '{"ok":true}' && valid.calls[0].body.system[0].text.includes('JSON'))
  for (const [args, change, expected] of [
    [{ json: true }, {}, 'DUAL_RAIL_INVALID_JSON'],
    [{ json: true }, { stop_reason: 'max_tokens' }, 'DUAL_RAIL_TRUNCATED_JSON'],
    [{}, { content: [] }, 'DUAL_RAIL_EMPTY_CONTENT'],
    [{}, { stop_reason: 'refusal' }, 'DUAL_RAIL_BAD_RESPONSE'],
    [{}, { model: null }, 'DUAL_RAIL_MODEL_MISMATCH'],
  ]) {
    resetCircuitBreakers()
    const failed = await run(args, { ...success, ...change })
    ok('public call stops on ' + expected, failed.calls.length === 1 && failed.error?.code === expected)
  }
  resetCircuitBreakers()
}
