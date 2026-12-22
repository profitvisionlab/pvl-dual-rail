import assert from 'node:assert/strict'
import { test } from 'node:test'
import { callOpenAI } from '../src/adapters/openai.mjs'

test('OpenAI fetch injection observes each physical attempt and never retries a ledger outage', async t => {
  t.mock.method(global, 'fetch', () => { throw new Error('Unexpected network fetch') })
  Object.assign(process.env, {
    OPENAI_API_KEY: 'fixture', OPENAI_BASE_URL: 'https://api.openai.com/v1',
    OPENAI_MAX_ATTEMPTS: '2', OPENAI_BACKOFF_BASE_MS: '1',
  })
  const attempts = []
  const call = { models: ['gpt-6-luna'], messages: [{ role: 'user', content: 'test' }], maxTokens: 100 }
  const result = await callOpenAI({ ...call, request: async (url, init) => {
    attempts.push([url, JSON.parse(init.body).model])
    if (attempts.length === 1) return new Response('rate limited', { status: 429 })
    return Response.json({
      model: 'gpt-6-luna', output: [{ type: 'message', content: [{ type: 'output_text', text: 'fixture' }] }],
      usage: { input_tokens: 10, output_tokens: 8, total_tokens: 18 },
    })
  } })
  assert.equal(result.usage.total_tokens, 18)
  assert.deepEqual(attempts, Array(2).fill(['https://api.openai.com/v1/responses', 'gpt-6-luna']))
  const unavailable = Object.assign(new Error('Ledger unavailable'), { code: 'LEDGER_UNAVAILABLE' })
  let failures = 0
  await assert.rejects(callOpenAI({ ...call, request: async () => { failures++; throw unavailable } }), e => e === unavailable)
  assert.equal(failures, 1)
})
