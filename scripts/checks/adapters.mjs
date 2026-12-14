import { withEnv, withFetch } from './mock.mjs'
import { callAnthropic, callOpenAI } from '../../src/index.mjs'

const messages = [{ role: 'user', content: 'ping' }]

export async function runAdapterChecks(ok) {
  for (const [name, call, model, other] of [
    ['ANTHROPIC', callAnthropic, 'claude-sonnet-5-5', 'claude-opus-5'],
    ['ANTHROPIC', callAnthropic, 'claude-opus-5-5', 'claude-opus-5'],
    ['OPENAI', callOpenAI, 'gpt-6.3-astra', 'gpt-6.2-sol'],
  ]) {
    const key = name + '_API_KEY'
    const run = (args = {}, handler = () => ({}), vars = {}) =>
      withEnv({ [key]: 'test', ...vars }, () => withFetch(handler, () => call({ models: [model], messages, ...args })))
    for (const [args, config, expected] of [
      [{ models: [] }, {}, 'DUAL_RAIL_BAD_MODEL'],
      [{ models: Array(1) }, {}, 'DUAL_RAIL_BAD_MODEL'],
      [{ models: ['not-approved'] }, {}, 'DUAL_RAIL_BAD_MODEL'],
      [{ models: [model, other] }, {}, 'DUAL_RAIL_BAD_MODEL'],
      [{ models: [model, 'not-approved'] }, {}, 'DUAL_RAIL_BAD_MODEL'],
      [{ sensitivity: 'internal' }, {}, 'DUAL_RAIL_INTERNAL_ON_FINOPS'],
      [{ internalContext: true }, {}, 'DUAL_RAIL_INTERNAL_ON_FINOPS'],
      [{ rail: 'enterprise' }, {}, 'DUAL_RAIL_INTERNAL_ON_FINOPS'],
      [{}, { [key]: '無效' }, 'DUAL_RAIL_BAD_KEY'],
      [{}, { [name + '_BASE_URL']: 'https://other.invalid/v1' }, 'DUAL_RAIL_BAD_ENDPOINT'],
    ]) {
      const { calls, error } = await run(args, undefined, config)
      ok(name + ' blocks before fetch ' + expected, !calls.length && error?.code === expected)
    }
    const scoped = await run({ apiKey: 'scoped-test' }, () => ({ status: 401 }))
    const headers = new Headers(scoped.calls[0].headers)
    ok(name + ' uses a request-specific credential only in headers',
      (headers.get('x-api-key') || headers.get('authorization')) ===
        (name === 'ANTHROPIC' ? 'scoped-test' : 'Bearer scoped-test') &&
      !JSON.stringify(scoped.calls[0].body).includes('scoped-test'))
    const blank = await run({ apiKey: '' })
    ok(name + ' refuses an empty explicit credential', !blank.calls.length && blank.error?.message.includes(key))
    const missing = await run({}, undefined, { [key]: undefined })
    ok(name + ' missing key', !missing.calls.length && missing.error?.message.includes(key))
    for (const status of [401, 403, 429, 503]) {
      const { calls, error } = await run({}, () => ({ status, body: 'private input' }))
      ok(name + ' stops at HTTP ' + status, calls.length === 1 && calls[0].redirect === 'error' &&
        error?.status === status && !error.message.includes('private input') &&
        (status >= 429 || error.code === 'DUAL_RAIL_KEY_REJECTED'))
    }
    for (const actual of [null, other, model + '-2026-12-01']) {
      const { calls, error } = await run({}, () => ({ body: { model: actual } }))
      ok(name + ' enforces exact response model ' + actual, calls.length === 1 &&
        error?.code === 'DUAL_RAIL_MODEL_MISMATCH' && error.mayHaveBilled)
    }
    const timeout = await run({}, () => { throw new Error('timeout') })
    ok(name + ' no silent replay', timeout.calls.length === 1 && timeout.error?.mayHaveBilled)
  }
}
