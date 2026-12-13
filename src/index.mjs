import { resolveRail } from './policy.mjs'
import { envInt } from './env.mjs'
import {
  resolveTier,
  runTier,
  getCircuitBreakerStatus,
  resetCircuitBreakers,
  HEAVY_CONTEXT_TOKENS,
} from './router.mjs'
import {
  callTogether,
  listTogetherModels,
  togetherTierName,
  isTogetherConfigured,
  GLM_TOGETHER_MODEL_ID,
} from './adapters/together.mjs'
import {
  callDeepInfra,
  listDeepInfraModels,
  deepInfraTierName,
  isDeepInfraConfigured,
} from './adapters/deepinfra.mjs'
import {
  callLightning,
  listLightningModels,
  lightningTierName,
  isLightningConfigured,
} from './adapters/lightning.mjs'
import {
  callOpenAI,
  listOpenAIModels,
  openAITierName,
  isOpenAIConfigured,
} from './adapters/openai.mjs'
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
  isTogetherConfigured,
  isDeepInfraConfigured,
  isLightningConfigured,
  isOpenAIConfigured,
  isEnterpriseConfigured,
  isEnterpriseMock,
  GLM_TOGETHER_MODEL_ID,
}

// Legacy exports for callers migrating from 0.5.0.
export const GLM_MODEL_ID = 'z-ai/glm-5.2'
export const FABLE5_MODEL_ID = 'anthropic/claude-fable-5'
export const GLM_MODEL_IDS = Object.freeze([GLM_MODEL_ID, GLM_TOGETHER_MODEL_ID])

/**
 * FinOps 供應商登錄表。chain 裡的名稱必須是這裡的 key。
 * envVar 是「沒設就跳過」判斷用的金鑰名稱，也會出現在 attempts 裡。
 */
const FINOPS_PROVIDERS = {
  together: {
    envVar: 'TOGETHER_API_KEY',
    configured: isTogetherConfigured,
    listModels: listTogetherModels,
    tierNameOf: togetherTierName,
    call: callTogether,
  },
  deepinfra: {
    envVar: 'DEEPINFRA_API_KEY',
    configured: isDeepInfraConfigured,
    listModels: listDeepInfraModels,
    tierNameOf: deepInfraTierName,
    call: callDeepInfra,
  },
  lightning: {
    envVar: 'LIGHTNING_API_KEY',
    configured: isLightningConfigured,
    listModels: listLightningModels,
    tierNameOf: lightningTierName,
    call: callLightning,
  },
  openai: {
    envVar: 'OPENAI_API_KEY',
    configured: isOpenAIConfigured,
    listModels: listOpenAIModels,
    tierNameOf: openAITierName,
    call: callOpenAI,
  },
}

export const DEFAULT_FINOPS_CHAIN = Object.freeze(['together'])

export function isFinopsConfigured() {
  return resolveFinopsChain().some(name => FINOPS_PROVIDERS[name].configured())
}

export function resolveFinopsChain(raw = process.env.DUAL_RAIL_FINOPS_CHAIN) {
  if (raw == null || String(raw).trim() === '') return DEFAULT_FINOPS_CHAIN.slice()
  const names = [...new Set(String(raw).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))]
  const unknown = names.filter((n) => !Object.hasOwn(FINOPS_PROVIDERS, n))
  if (unknown.length || !names.length) {
    const err = new Error(
      `DUAL_RAIL_FINOPS_CHAIN 無效（${unknown.length ? `不認得：${unknown.join(', ')}` : '清單是空的'}）；` +
        `可用：${Object.keys(FINOPS_PROVIDERS).join(', ')}`,
    )
    err.code = 'DUAL_RAIL_BAD_CHAIN'
    throw err
  }
  return names
}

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

export function listTierModels(tier, rail = 'finops', task) {
  if (rail === 'enterprise') return listEnterpriseModels(tier)
  if (rail !== 'finops') throw new Error('Invalid rail')
  const first = resolveFinopsChain().map((n) => FINOPS_PROVIDERS[n]).find((p) => p.configured())
  return first ? first.listModels(tier, task) : []
}

/**
 * @param {object} opts
 * @param {'finops'|'enterprise'} [opts.rail]
 * @param {'public'|'published'|'internal'} [opts.sensitivity]
 * @param {boolean} [opts.internalContext=false]
 * @param {object[]} [opts.tools] - OpenAI function 格式，原樣送給 finops adapter；enterprise 軌丟 DUAL_RAIL_TOOLS_UNSUPPORTED
 * @param {string|object} [opts.toolChoice] - 對應 tool_choice（'auto'／'none'／'required'／{type:'function',function:{name}}）
 * @param {string[]} [opts.excludeModels] - finops 軌：從每家供應商解析出的模型清單剔除這些 id。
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
  // DUAL_RAIL_FORCE_TIER：把整條 finops 軌釘在某一層，蓋過 task 對應與
  // contextTokens 啟發式。
  //
  // 🔴 **預設就該是沒有設定。** 它原本的理由是 NIM 免費期內讓旗艦吃真實流量；
  // NIM 已於 2026-09-07 除役，那個理由消失了。在 Together 上釘 tier3 等於
  // 每個輕量任務都付旗艦價——要用它必須有當下的、寫下來的理由。
  // enterprise 軌不受影響（它有自己的成本結構與合規理由）。
  const forced = decision.rail === 'finops' ? envInt('DUAL_RAIL_FORCE_TIER', null) : null
  const startTier = resolveTier({
    tier: (forced === 1 || forced === 2 || forced === 3) ? forced : tierOpt,
    task,
    contextTokens,
  })

  if (decision.rail === 'finops') {
    // 後面的供應商只在前面的斷線、限流或斷路器跳開時接手，那是降級，
    // 所以回傳值會標 fellBack，讓呼叫端與日誌看得出來「為什麼換了供應商」，
    // 不是只看到換了供應商這個結果。
    const chain = resolveFinopsChain()
    const providers = chain.map((name) => ({ name, ...FINOPS_PROVIDERS[name] }))

    if (!providers.some((p) => p.configured())) {
      const err = new Error(
        `FinOps rail selected but no provider in chain [${chain.join(',')}] is configured ` +
          `(set one of: ${providers.map((p) => p.envVar).join(', ')})`,
      )
      err.code = 'DUAL_RAIL_FINOPS_UNCONFIGURED'
      err.attempts = providers.map((p) => ({ provider: p.name, skipped: 'not-configured', envVar: p.envVar }))
      throw err
    }

    const callArgs = { system, messages, maxTokens, json, tools, toolChoice }
    const exclude = Array.isArray(excludeModels) ? excludeModels : []
    const runOn = (p) =>
      runTier({
        listModels: (tier) => p.listModels(tier, task).filter((m) => !exclude.includes(m)),
        callTier: ({ models, ...rest }) =>
          p.call({
            models,
            system: rest.system,
            messages: rest.messages,
            maxTokens: rest.maxTokens,
            json: rest.json,
            tools: rest.tools,
            toolChoice: rest.toolChoice,
          }),
        callArgs,
        tierNameOf: p.tierNameOf,
        startTier,
        escalate,
        contextTokens,
        breakerPrefix: `finops-${p.name}`,
        providerLabel: p.name,
      })

    const base = { rail: 'finops', railReason: decision.reason, railForced: decision.forced, finopsChain: chain }

    // 「沒設定」與「試了但失敗」要分開記：只有後者算降級。
    // 混在一起的話，沒設備援金鑰時每一次正常的主力呼叫都會被標成
    // 「降級」—— 日誌看起來像天天在降級，真正的降級反而被淹沒。
    // 這與 buyerKb/retrieve.ts 移除那個永遠成立的 fallback 是同一條理由：
    // 降級要能被區分成「暫時性」與「設定就是這樣」。
    //
    // 供應商層級的紀錄（skipped／error）依 chain 順序放在 attempts 前段，
    // 後面接成功那一家的 tier 層級紀錄。
    const skipped = []
    const failed = []
    const providerAttempts = []
    for (const p of providers) {
      if (!p.configured()) {
        skipped.push({ name: p.name, error: `${p.envVar} not set` })
        providerAttempts.push({ provider: p.name, skipped: 'not-configured', envVar: p.envVar })
        continue
      }
      try {
        const result = await runOn(p)
        return {
          ...result,
          ...base,
          attempts: [...providerAttempts, ...(result.attempts || []).map((a) => ({ provider: p.name, ...a }))],
          ...(failed.length
            ? {
                fellBack: true,
                fallbackFrom: failed[0].name,
                fallbackChain: failed.map((a) => a.name),
                fallbackReason: failed[failed.length - 1].error,
              }
            : {}),
          ...(skipped.length ? { skippedProviders: skipped.map((s) => s.name) } : {}),
        }
      } catch (e) {
        if (e?.fatal) throw e
        const error = e?.message ?? String(e)
        failed.push({ name: p.name, error })
        providerAttempts.push({
          provider: p.name,
          error,
          ...(e?.code || e?.cause?.code ? { code: e.code || e.cause.code } : {}),
          ...(Array.isArray(e?.attempts) ? { tiers: e.attempts } : {}),
        })
      }
    }
    const attempted = [...failed, ...skipped]

    const err = new Error(
      `All finops providers failed/unconfigured: ${attempted.map((a) => `${a.name}: ${a.error}`).join(' | ')}`,
    )
    err.code = 'DUAL_RAIL_FINOPS_EXHAUSTED'
    err.attempts = providerAttempts
    throw err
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
