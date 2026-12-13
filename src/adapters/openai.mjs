import { createOpenAICompatAdapter } from './openai-compat.mjs'

const adapter = createOpenAICompatAdapter({
  id: 'openai',
  label: 'OpenAI',
  envPrefix: 'OPENAI',
  useResponses: () => true,
})

export const listOpenAIModels = adapter.listModels
export const openAITierName = adapter.tierName
export const isOpenAIConfigured = adapter.isConfigured
export const callOpenAI = adapter.call
