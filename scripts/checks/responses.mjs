import { withEnv, withFetch } from './mock.mjs'
import { buildResponsesBody, parseResponsesResult, responsesUrl } from '../../src/adapters/responses.mjs'
import { callOpenAI, listOpenAIModels } from '../../src/adapters/openai.mjs'

const TOOLS = [{ type: 'function', function: { name: 'get_store_hours', description: 'Hours', parameters: { type: 'object', properties: { branch: { type: 'string' } } } } }]
const MSG = [{ role: 'user', content: '暖麥烘焙信義店幾點開門？' }]

/** Responses 形狀的回覆。 */
function response({ text, calls, status = 'completed', reason, reasoning = false, cached = 0, reasoningTokens = 0 } = {}) {
  const output = []
  if (reasoning) output.push({ type: 'reasoning', id: 'rs_1', summary: [] })
  for (const c of calls || []) output.push({ type: 'function_call', id: `fc_${c.id}`, call_id: c.id, name: c.name, arguments: c.arguments, status: 'completed' })
  if (text != null) output.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })
  return {
    id: 'resp_1', object: 'response', model: 'gpt-5.6-luna', status,
    ...(reason ? { incomplete_details: { reason } } : {}),
    output,
    usage: { input_tokens: 120, input_tokens_details: { cached_tokens: cached }, output_tokens: 40, output_tokens_details: { reasoning_tokens: reasoningTokens }, total_tokens: 160 },
  }
}
const CALL = { id: 'call_abc', name: 'get_store_hours', arguments: '{"branch":"信義店"}' }

function unitChecks(ok) {
  const body = buildResponsesBody({
    model: 'gpt-5.6-luna',
    system: '系統提示',
    messages: [
      { role: 'system', content: '第二段系統' },
      ...MSG,
      { role: 'assistant', content: null, tool_calls: [{ id: 'call_abc', type: 'function', function: { name: 'get_store_hours', arguments: '{"branch":"信義店"}' } }] },
      { role: 'tool', tool_call_id: 'call_abc', content: '{"open":"07:30"}' },
    ],
    maxTokens: 900, json: true, tools: TOOLS, toolChoice: { type: 'function', function: { name: 'get_store_hours' } },
  })
  const plain = buildResponsesBody({ model: 'm', system: '系統提示', messages: [{ role: 'system', content: '第二段系統' }, ...MSG] })
  ok('responses body: 非 JSON 模式 → system 與 system 訊息合併成 instructions', plain.instructions === '系統提示\n\n第二段系統', plain.instructions)
  ok('responses body: JSON 模式 → 系統提示改成 developer 訊息放進 input（OpenAI 只認 input 裡的 json 字樣）',
    !('instructions' in body) && body.input.some((i) => i.role === 'developer' && i.content === '系統提示\n\n第二段系統'), JSON.stringify(body.input.slice(0, 2)))
  const noJsonWord = buildResponsesBody({ model: 'm', system: '只輸出結果', messages: MSG, json: true })
  ok('responses body: JSON 模式且全文沒有 json 字樣 → 補一句 developer 要求', noJsonWord.input.some((i) => i.role === 'developer' && /json/i.test(i.content)))
  const hasJsonWord = buildResponsesBody({ model: 'm', messages: [{ role: 'user', content: 'return json please' }], json: true })
  ok('responses body: JSON 模式且 input 已有 json 字樣 → 不多補', !hasJsonWord.input.some((i) => i.role === 'developer'))
  ok('responses body: store:false、max_output_tokens、沒有 messages 欄位', body.store === false && body.max_output_tokens === 900 && !('messages' in body))
  ok('responses body: json → text.format json_object', body.text?.format?.type === 'json_object')
  ok('responses body: tools 攤平成 {type,name,parameters}', body.tools?.[0]?.name === 'get_store_hours' && !body.tools[0].function)
  ok('responses body: tool_choice function 形狀轉換', body.tool_choice?.type === 'function' && body.tool_choice.name === 'get_store_hours')
  const types = body.input.map((i) => i.type ?? i.role).join(',')
  ok('responses body: assistant tool_calls → function_call、tool → function_call_output', types === 'developer,developer,user,function_call,function_call_output', types)
  const fc = body.input.find((i) => i.type === 'function_call')
  ok('responses body: function_call 帶 call_id、不帶 id（實測回填不需要推理項目）', fc.call_id === 'call_abc' && !('id' in fc) && fc.arguments === '{"branch":"信義店"}', JSON.stringify(fc))
  ok('responses body: 沒給 tools 就不帶 tools／tool_choice', !('tools' in buildResponsesBody({ model: 'm', messages: MSG, toolChoice: 'auto' })))

  const p1 = parseResponsesResult(response({ calls: [CALL], reasoning: true, reasoningTokens: 9, cached: 64 }))
  ok('responses parse: function_call → toolCalls＋message.tool_calls', p1.toolCalls[0]?.id === 'call_abc' && p1.message.tool_calls?.[0]?.function?.name === 'get_store_hours' && p1.message.content === null)
  ok('responses parse: 有工具呼叫 → finishReason tool_calls', p1.finishReason === 'tool_calls')
  ok('responses parse: usage 轉 chat 形狀並保留原始 usage', p1.usage.prompt_tokens === 120 && p1.usage.prompt_tokens_details.cached_tokens === 64 && p1.usage.responses?.output_tokens_details?.reasoning_tokens === 9)
  const p2 = parseResponsesResult(response({ text: '七點半開門。' }))
  ok('responses parse: 沒有 output_text 時從 message item 組出文字', p2.text === '七點半開門。' && p2.finishReason === 'stop')
  const p3 = parseResponsesResult(response({ status: 'incomplete', reason: 'max_output_tokens', reasoning: true, reasoningTokens: 900 }))
  ok('responses parse: incomplete／max_output_tokens → length＋hasReasoning', p3.finishReason === 'length' && p3.hasReasoning && p3.text === '')

  ok('responsesUrl: base 與 chat/completions URL 都換成 /responses',
    responsesUrl('https://api.openai.com/v1/') === 'https://api.openai.com/v1/responses' &&
    responsesUrl('https://api.openai.com/v1/chat/completions') === 'https://api.openai.com/v1/responses')
}

async function openaiChecks(ok) {
  const env = { OPENAI_API_KEY: 'sk-test_123' }
  for (const [i, model] of ['gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra'].entries()) {
    const { calls, result } = await withEnv(env, () =>
      withFetch(() => ({ body: { ...response({ text: 'ok' }), model } }), () =>
        callOpenAI({ models: listOpenAIModels(i + 1), messages: MSG })))
    ok('OpenAI tier ' + (i + 1) + ' uses direct Responses', calls.length === 1 &&
      calls[0].url === 'https://api.openai.com/v1/responses' && calls[0].body.model === model &&
      calls[0].body.store === false && result?.model === model && result.requestedModel === model)
  }
  {
    const { error } = await withEnv(env, () =>
      withFetch(() => ({ body: response({ calls: [CALL], status: 'incomplete', reason: 'max_output_tokens' }) }), () =>
        callOpenAI({ models: ['gpt-5.6-luna'], messages: MSG, tools: TOOLS })))
    ok('OpenAI partial tool call is never actionable', error?.code === 'DUAL_RAIL_TRUNCATED_TOOL')
  }
  {
    const { calls, result, error } = await withEnv(env, () =>
      withFetch(() => ({ body: response({ calls: [CALL], reasoning: true, cached: 64 }) }), () =>
        callOpenAI({ models: ['gpt-5.6-luna'], system: 's', messages: MSG, maxTokens: 800, tools: TOOLS, toolChoice: 'auto' })))
    ok('openai: 走 https://api.openai.com/v1/responses', calls[0]?.url === 'https://api.openai.com/v1/responses', calls[0]?.url ?? error?.message)
    ok('openai: result.api＝responses、toolCalls 正規化、cachedTokens 讀得到', result?.api === 'responses' && result.toolCalls[0]?.id === 'call_abc' && result.cachedTokens === 64, JSON.stringify(result?.toolCalls))
    ok('openai: tool_calls 回覆不算 truncated', result?.finishReason === 'tool_calls' && result.truncated === false)
  }
  {
    // 回填第二輪：直接 push result.message（chat 形狀）＋ tool 訊息
    const { calls, result } = await withEnv(env, () =>
      withFetch(() => ({ body: { ...response({ text: '暖麥烘焙信義店早上 7:30 開門。' }), model: 'gpt-6.3-astra' } }), async () => {
        const first = parseResponsesResult(response({ calls: [CALL] }))
        return callOpenAI({ models: ['gpt-6.3-astra'], messages: [...MSG, first.message, { role: 'tool', tool_call_id: 'call_abc', content: '{"open":"07:30"}' }], maxTokens: 800, tools: TOOLS })
      }))
    const input = calls[0]?.body?.input || []
    ok('openai 來回: 第二輪 input 帶 function_call 與同 call_id 的 function_call_output',
      input.some((i) => i.type === 'function_call' && i.call_id === 'call_abc') && input.some((i) => i.type === 'function_call_output' && i.call_id === 'call_abc'), JSON.stringify(input))
    ok('openai 來回: 最終文字正確', result?.text === '暖麥烘焙信義店早上 7:30 開門。')
  }
  {
    const { error } = await withEnv(env, () =>
      withFetch(() => ({ body: { ...response({ status: 'incomplete', reason: 'max_output_tokens', reasoning: true, reasoningTokens: 50 }), model: 'gpt-5.6-sol' } }), () =>
        callOpenAI({ models: ['gpt-5.6-sol'], messages: MSG, maxTokens: 50 })))
    ok('openai: 推理吃光 max_output_tokens → DUAL_RAIL_REASONING_EXHAUSTED', error?.code === 'DUAL_RAIL_REASONING_EXHAUSTED', error?.message)
  }
  {
    const { result } = await withEnv(env, () =>
      withFetch(() => ({ body: response({ text: '寫到一半', status: 'incomplete', reason: 'max_output_tokens' }) }), () =>
        callOpenAI({ models: ['gpt-5.6-luna'], messages: MSG, maxTokens: 10 })))
    ok('openai: 有文字但 incomplete → truncated', result?.truncated === true && result.text === '寫到一半')
  }
  {
    const { calls } = await withEnv(env, () =>
      withFetch(() => ({ body: response({ text: '{"ok":true}' }) }), () => callOpenAI({ models: ['gpt-5.6-luna'], messages: MSG, maxTokens: 50, json: true })))
    ok('openai: json:true → text.format json_object', calls[0]?.body?.text?.format?.type === 'json_object')
  }
}

export async function runResponsesChecks(ok) {
  unitChecks(ok)
  await openaiChecks(ok)
}
