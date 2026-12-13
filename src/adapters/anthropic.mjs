import { tierModels } from '../models.mjs'
import { directRequest, directResult, tierName } from '../direct.mjs'

export const listAnthropicModels = tier => tierModels('anthropic', tier)
export const anthropicTierName = tierName
export const isAnthropicConfigured = () => Boolean(process.env.ANTHROPIC_API_KEY)

function blocks(content) {
  return Array.isArray(content) ? content.slice() : content ? [{ type: 'text', text: content }] : []
}

function messagesBody({ model, system, messages = [], maxTokens = 1200, json, tools, toolChoice }) {
  const instructions = blocks(system)
  const body = { model, max_tokens: maxTokens, messages: [] }
  for (const message of messages) {
    const { role, content } = message
    if (role === 'system' || role === 'developer') {
      instructions.push(...blocks(content))
    } else if (role === 'tool') {
      const result = { type: 'tool_result', tool_use_id: message.tool_call_id, content }
      const previous = body.messages.at(-1)
      if (previous?.content?.[0]?.type === 'tool_result') previous.content.push(result)
      else body.messages.push({ role: 'user', content: [result] })
    } else if (role === 'assistant' && message.tool_calls?.length) {
      const calls = message.tool_calls.map(({ id, function: fn }) => ({
        type: 'tool_use', id, name: fn.name,
        input: typeof fn.arguments === 'string' ? JSON.parse(fn.arguments) : fn.arguments,
      }))
      body.messages.push({ role, content: [...blocks(content), ...calls] })
    } else {
      body.messages.push({ role, content })
    }
  }
  if (json) instructions.push({ type: 'text', text: 'Return only valid JSON, without Markdown fences.' })
  if (instructions.length) body.system = instructions
  if (tools?.length) {
    body.tools = tools.map(({ function: fn }) => ({
      name: fn.name, description: fn.description, input_schema: fn.parameters ?? { type: 'object', properties: {} },
    }))
    if (toolChoice != null) {
      body.tool_choice = typeof toolChoice === 'string'
        ? { type: toolChoice === 'required' ? 'any' : toolChoice }
        : { type: 'tool', name: toolChoice.function.name }
    }
  }
  return body
}

function tokenUsage(raw) {
  if (!raw) return null
  const prompt = raw.input_tokens == null ? null :
    raw.input_tokens + (raw.cache_creation_input_tokens ?? 0) + (raw.cache_read_input_tokens ?? 0)
  return {
    ...raw,
    prompt_tokens: prompt,
    completion_tokens: raw.output_tokens ?? null,
    total_tokens: prompt == null || raw.output_tokens == null ? null : prompt + raw.output_tokens,
    prompt_tokens_details: { cached_tokens: raw.cache_read_input_tokens ?? null },
  }
}

export async function callAnthropic(options) {
  const { data, identity } = await directRequest('anthropic', options, messagesBody)
  const usage = tokenUsage(data.usage)
  if (!Array.isArray(data.content) || data.error ||
      (data.stop_reason && !['end_turn', 'stop_sequence', 'max_tokens', 'tool_use'].includes(data.stop_reason)) ||
      data.content.some(block => !block?.type || (block.type === 'tool_use' && (!block.name || !block.id || !block.input)))) {
    throw Object.assign(new Error('Invalid or refused Anthropic response'), {
      code: 'DUAL_RAIL_BAD_RESPONSE', usage, mayHaveBilled: true,
    })
  }
  const text = data.content.filter(b => b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('')
  const toolCalls = data.content.filter(b => b.type === 'tool_use').map(b => ({
    id: b.id, name: b.name, arguments: JSON.stringify(b.input),
  }))
  const message = { role: 'assistant', content: text || null }
  if (toolCalls.length) {
    message.tool_calls = toolCalls.map(({ id, name, arguments: args }) => ({
      id, type: 'function', function: { name, arguments: args },
    }))
  }
  return directResult(identity, {
    text, toolCalls, message, usage,
    finishReason: data.stop_reason === 'tool_use' ? 'tool_calls' : data.stop_reason,
    hasReasoning: data.content.some(b => b.type === 'thinking'),
  }, options.json)
}
