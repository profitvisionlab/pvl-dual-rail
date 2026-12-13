import { createOpenAICompatAdapter } from './openai-compat.mjs'

const adapter = createOpenAICompatAdapter({
  id: 'deepinfra',
  label: 'DeepInfra',
  envPrefix: 'DEEPINFRA',
})

export const listDeepInfraModels = adapter.listModels
export const deepInfraTierName = adapter.tierName
export const isDeepInfraConfigured = adapter.isConfigured
export const callDeepInfra = adapter.call
