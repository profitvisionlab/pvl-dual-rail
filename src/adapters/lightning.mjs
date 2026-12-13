import { createOpenAICompatAdapter } from './openai-compat.mjs'

const OPENAI_REASONING = /^openai\/(?:gpt-[56]|o\d)/

const adapter = createOpenAICompatAdapter({
  id: 'lightning',
  label: 'Lightning',
  envPrefix: 'LIGHTNING',
  // 2026-09-17 實測：openai/gpt-5.5 帶 max_tokens 回 500「please use MaxCompletionTokens」
  maxTokensField: (model) => (OPENAI_REASONING.test(model) ? 'max_completion_tokens' : 'max_tokens'),
  // 2026-09-17 實測：OpenAI 推理世代在 /chat/completions 拒絕「推理＋tools」，
  // 走 /responses 才能帶工具（gpt-5.5、gpt-5.6 luna／terra／sol 來回成功）。
  // 不帶工具時維持 chat（五語跑分就是走 chat，行為不變）。
  // gpt-6-astra 在 Lightning 的 /responses 回「does not support the Responses API」→
  // 丟 DUAL_RAIL_TOOLS_UNSUPPORTED、換下一個模型；要讓 GPT-6 帶工具請走 openai 直連。
  // LIGHTNING_RESPONSES=never 可整個關掉（例如閘道改版時先退回 chat）。
  useResponses: (model, { tools } = {}) =>
    process.env.LIGHTNING_RESPONSES !== 'never' && Array.isArray(tools) && tools.length > 0 && OPENAI_REASONING.test(model),
})

export const listLightningModels = adapter.listModels
export const lightningTierName = adapter.tierName
export const isLightningConfigured = adapter.isConfigured
export const callLightning = adapter.call
