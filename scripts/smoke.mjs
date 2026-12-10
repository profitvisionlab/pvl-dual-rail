#!/usr/bin/env node
// Verifiable dual-rail smoke — no live network required for policy checks.
// Enterprise path uses ENTERPRISE_ADAPTER=mock.
//
//   npm test
//
// Claims:
//   1) internalContext + rail=finops → rejected (DUAL_RAIL_INTERNAL_ON_FINOPS)
//   2) internalContext alone → enterprise mock succeeds
//   3) sensitivity=published → finops selected by policy
//   4) explicit rail=enterprise → enterprise mock
//   5) sensitivity=internal + rail=finops → rejected (explicit rail is not an opt-out)
//   6) DeepInfra／Lightning adapters, finops chain, tool-call passthrough —
//      mock fetch only (scripts/checks/*), no network, no real keys
//   7) 0.5.0 extras from pvl-os: GLM firewall (excludeModels), task-aware lists,
//      translate/technical tasks, Vertex ADC configured check

process.env.ENTERPRISE_ADAPTER = process.env.ENTERPRISE_ADAPTER || 'mock'

import { fileURLToPath } from 'node:url'
try { process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url))) }
catch { /* optional */ }

import { resolveRail, finopsAllowed } from '../src/policy.mjs'
import { chatComplete, resetCircuitBreakers } from '../src/index.mjs'
import { assertAsciiKey, finishFlags } from '../src/env.mjs'
import { runAdapterChecks } from './checks/adapters.mjs'
import { runChainToolChecks } from './checks/chain-tools.mjs'
import { runResponsesChecks } from './checks/responses.mjs'
import { runExtrasChecks } from './checks/extras.mjs'

const results = []
function ok(name, cond, detail = '') {
  results.push({ name, pass: Boolean(cond), detail })
  console.log(`${cond ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`)
}

resetCircuitBreakers()

let blocked = false
let code = ''
try {
  resolveRail({ rail: 'finops', internalContext: true })
} catch (e) {
  blocked = true
  code = e.code || ''
}
ok('internalContext forbids finops', blocked && code === 'DUAL_RAIL_INTERNAL_ON_FINOPS', code)

const d2 = resolveRail({ internalContext: true })
ok('internalContext → enterprise', d2.rail === 'enterprise' && d2.forced, d2.reason)

const d3 = resolveRail({ sensitivity: 'published' })
ok('published → finops', d3.rail === 'finops', d3.reason)
ok('finopsAllowed(published)', finopsAllowed({ sensitivity: 'published' }))
ok('!finopsAllowed(internal ctx)', !finopsAllowed({ internalContext: true }))

let blockedSens = false
let codeSens = ''
try {
  resolveRail({ rail: 'finops', sensitivity: 'internal' })
} catch (e) {
  blockedSens = true
  codeSens = e.code || ''
}
ok(
  "sensitivity='internal' forbids explicit finops",
  blockedSens && codeSens === 'DUAL_RAIL_INTERNAL_ON_FINOPS',
  codeSens,
)
ok('!finopsAllowed(sensitivity internal)', !finopsAllowed({ sensitivity: 'internal' }))

try {
  const r = await chatComplete({
    system: 'You are a boundary-bound assistant.',
    messages: [{ role: 'user', content: 'INTERNAL memo: Q3 runway is confidential.' }],
    maxTokens: 64,
    internalContext: true,
    tier: 1,
    escalate: false,
  })
  ok(
    'enterprise mock answers internal',
    r.rail === 'enterprise' && r.text.includes('enterprise-mock') && r.provider.startsWith('vertex'),
    `${r.rail} · ${r.model}`,
  )
} catch (e) {
  ok('enterprise mock answers internal', false, e.message)
}

try {
  const r = await chatComplete({
    system: 'ok',
    messages: [{ role: 'user', content: 'ping' }],
    rail: 'enterprise',
    tier: 2,
    escalate: false,
  })
  ok('explicit enterprise rail', r.rail === 'enterprise' && r.railReason === 'explicit', r.tierName)
} catch (e) {
  ok('explicit enterprise rail', false, e.message)
}

// FinOps 主力（Together）。模型清單未設定時視為未接，不算失敗——本套件不內建清單。
if (process.env.TOGETHER_API_KEY && process.env.TOGETHER_TIER1_MODELS) {
  try {
    const r = await chatComplete({
      system: 'Reply with exactly: pong',
      messages: [{ role: 'user', content: 'ping' }],
      sensitivity: 'public',
      maxTokens: 32,
      tier: 1,
      escalate: true,
    })
    ok('finops live via Together (optional)', r.rail === 'finops' && r.text.length > 0, `${r.provider} · ${r.model}`)
  } catch (e) {
    ok('finops live via Together (optional)', false, e.message)
  }
} else {
  ok('finops live via Together skipped (no TOGETHER_API_KEY/TIER1_MODELS)', true, 'policy-only run')
}

if (process.env.OPENROUTER_API_KEY) {
  try {
    const r = await chatComplete({
      system: 'Reply with exactly: pong',
      messages: [{ role: 'user', content: 'ping' }],
      sensitivity: 'public',
      maxTokens: 32,
      tier: 1,
      escalate: true,
    })
    ok('finops live (optional)', r.rail === 'finops' && r.text.length > 0, `${r.model}`)
  } catch (e) {
    ok('finops live (optional)', false, e.message)
  }
} else {
  ok('finops live skipped (no OPENROUTER_API_KEY)', true, 'policy-only run')
}

// ── C1／C2（2026-09-06）：結果旗標與 key 預檢，不需網路 ──
ok('finishFlags: stop → 無旗標', (() => { const f = finishFlags('stop', { hasContent: true }); return !f.truncated && !f.reasoningExhausted && f.finishReason === 'stop' })())
ok('finishFlags: length＋內容 → truncated', finishFlags('length', { hasContent: true, hasReasoning: true }).truncated === true)
ok('finishFlags: length＋無內容＋reasoning → reasoningExhausted', (() => { const f = finishFlags('length', { hasContent: false, hasReasoning: true }); return f.reasoningExhausted && !f.truncated })())
ok('finishFlags: Gemini MAX_TOKENS 也算 length', finishFlags('MAX_TOKENS', { hasContent: true }).truncated === true)
ok('assertAsciiKey: 正常 key 通過', assertAsciiKey('X', 'sk-abc_123') === 'sk-abc_123')
ok('assertAsciiKey: 含中文直接擋', (() => { try { assertAsciiKey('X', 'sk-abc你'); return false } catch (e) { return e.code === 'DUAL_RAIL_BAD_KEY' && /位置 6/.test(e.message) } })())
ok('assertAsciiKey: 含換行直接擋', (() => { try { assertAsciiKey('X', 'sk-abc\n'); return false } catch (e) { return e.code === 'DUAL_RAIL_BAD_KEY' } })())
try {
  const r = await chatComplete({ system: 's', messages: [{ role: 'user', content: 'hi' }], internalContext: true })
  ok('enterprise mock 結果帶三個旗標', 'truncated' in r && 'reasoningExhausted' in r && 'finishReason' in r && r.truncated === false, JSON.stringify({ f: r.finishReason, t: r.truncated, x: r.reasoningExhausted }))
} catch (e) { ok('enterprise mock 結果帶三個旗標', false, e.message) }

// ── 0.3.0：新 adapter／chain／tools，全部 mock fetch ──
await runAdapterChecks(ok)
resetCircuitBreakers()
await runChainToolChecks(ok)
await runResponsesChecks(ok)
resetCircuitBreakers()

// ── 0.5.0：自 pvl-os 回補的 extras ──
await runExtrasChecks(ok)
resetCircuitBreakers()

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length) {
  console.error('Failed:', failed.map((f) => f.name).join(', '))
  process.exit(1)
}
