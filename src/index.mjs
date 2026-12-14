import { resolveRail } from './policy.mjs'
import {
  resolveTier,
  runTier,
  getCircuitBreakerStatus,
  resetCircuitBreakers,
  HEAVY_CONTEXT_TOKENS,
} from './router.mjs'
import { callAnthropic, listAnthropicModels, anthropicTierName, isAnthropicConfigured } from './adapters/anthropic.mjs'
export { callOpenAI, isOpenAIConfigured } from './adapters/openai.mjs'
import {
  assertNoToolsForEnterprise,
  callEnterprise,
  listEnterpriseModels,
  enterpriseTierName,
  isEnterpriseConfigured,
  isEnterpriseMock,
} from './adapters/enterprise.mjs'

export {
  resolveRail,
  resolveTier,
  getCircuitBreakerStatus,
  resetCircuitBreakers,
  HEAVY_CONTEXT_TOKENS,
  callAnthropic,
  isAnthropicConfigured,
  isEnterpriseConfigured,
  isEnterpriseMock,
}

// Public routing is central policy. Local configuration cannot add a fallback.
export const DEFAULT_FINOPS_CHAIN = Object.freeze(['anthropic'])
export const isFinopsConfigured = isAnthropicConfigured
export const resolveFinopsChain = () => [...DEFAULT_FINOPS_CHAIN]

/**
 * Build a system message shaped for Anthropic-style prompt caching.
 */
export function buildCachedSystem(staticPrefix, dynamicTail = '', { enableCache = true } = {}) {
  if (!enableCache || !staticPrefix) {
    return dynamicTail ? `${staticPrefix}\n\n${dynamicTail}` : staticPrefix
  }
  const blocks = [
    {
      type: 'text',
      text: staticPrefix,
      cache_control: { type: 'ephemeral' },
    },
  ]
  if (dynamicTail) blocks.push({ type: 'text', text: dynamicTail })
  return blocks
}

export function listTierModels(tier, rail = 'finops') {
  if (rail === 'enterprise') return listEnterpriseModels(tier)
  if (rail !== 'finops') throw new Error('Invalid rail')
  return isAnthropicConfigured() ? listAnthropicModels(tier) : []
}

/**
 * @param {object} opts
 * @param {'finops'|'enterprise'} [opts.rail]
 * @param {'public'|'published'|'internal'} [opts.sensitivity]
 * @param {boolean} [opts.internalContext=false]
 * @param {object[]} [opts.tools] - OpenAI function 格式，由 adapter 轉換為 Messages 格式；enterprise 軌丟 DUAL_RAIL_TOOLS_UNSUPPORTED
 * @param {string|object} [opts.toolChoice] - 對應 tool_choice（'auto'／'none'／'required'／{type:'function',function:{name}}）
 * @param {string[]} [opts.excludeModels] - finops 軌：排除選定的模型即停止。
 */
export async function chatComplete({
  system,
  messages,
  maxTokens = 1200,
  contextTokens,
  task,
  tier: tierOpt,
  json = false,
  escalate = true,
  rail: railOpt,
  sensitivity,
  internalContext = false,
  tools,
  toolChoice,
  excludeModels = [],
} = {}) {
  // 政策閘門永遠第一個跑：tools 等功能參數不得影響 rail 判定
  const decision = resolveRail({ rail: railOpt, sensitivity, internalContext })
  const startTier = resolveTier({ tier: tierOpt, task, contextTokens })

  if (decision.rail === 'finops') {
    if (!isAnthropicConfigured()) {
      throw Object.assign(new Error('ANTHROPIC_API_KEY missing'), {
        code: 'DUAL_RAIL_FINOPS_UNCONFIGURED',
        attempts: [{ provider: 'anthropic', skipped: 'not-configured', envVar: 'ANTHROPIC_API_KEY' }],
      })
    }
    const result = await runTier({
      listModels: tier => listAnthropicModels(tier).filter(id => !excludeModels.includes(id)),
      callTier: callAnthropic,
      callArgs: { system, messages, maxTokens, json, tools, toolChoice, sensitivity },
      tierNameOf: anthropicTierName,
      startTier,
      escalate: false,
      contextTokens,
      breakerPrefix: 'finops-anthropic',
      providerLabel: 'anthropic',
    })
    return {
      ...result,
      rail: decision.rail,
      railReason: decision.reason,
      railForced: decision.forced,
      finopsChain: resolveFinopsChain(),
    }
  }

  // enterprise
  // 工具呼叫在 enterprise 軌不支援：明確丟錯，**絕不**因此改走 finops
  assertNoToolsForEnterprise({ tools, toolChoice, messages })
  if (!isEnterpriseConfigured()) {
    const err = new Error(
      'Enterprise rail selected but not configured (set VERTEX_PROJECT_ID and VERTEX_LOCATION with ADC or VERTEX_ACCESS_TOKEN)',
    )
    err.code = 'ENTERPRISE_NOT_CONFIGURED'
    throw err
  }

  const result = await runTier({
    listModels: listEnterpriseModels,
    callTier: ({ models, ...rest }) => callEnterprise({
      models,
      system: rest.system,
      messages: rest.messages,
      maxTokens: rest.maxTokens,
      json: rest.json,
    }),
    callArgs: { system, messages, maxTokens, json },
    tierNameOf: enterpriseTierName,
    startTier,
    escalate,
    contextTokens,
    breakerPrefix: 'enterprise',
    providerLabel: 'vertex',
  })
  return {
    ...result,
    rail: 'enterprise',
    railReason: decision.reason,
    railForced: decision.forced,
  }
}
