import { tierModels } from '../models.mjs'
import { directRequest, directResult, tierName } from '../direct.mjs'
import { buildResponsesBody, parseResponsesResult } from './responses.mjs'

export const listOpenAIModels = tier => tierModels('openai', tier)
export const openAITierName = tierName
export const isOpenAIConfigured = () => Boolean(process.env.OPENAI_API_KEY)

export async function callOpenAI(options) {
  const { data, identity } = await directRequest('openai', options, args => {
    const system = Array.isArray(args.system)
      ? args.system.map(block => typeof block === 'string' ? block : block.text).join('\n\n')
      : args.system
    return buildResponsesBody({ ...args, system })
  })
  const capped = data.status === 'incomplete' && data.incomplete_details?.reason === 'max_output_tokens'
  if (data.error || (data.status && data.status !== 'completed' && !capped)) {
    throw Object.assign(new Error('OpenAI response failed'), { code: 'DUAL_RAIL_BAD_RESPONSE', mayHaveBilled: true })
  }
  return directResult(identity, parseResponsesResult(data), options.json)
}
