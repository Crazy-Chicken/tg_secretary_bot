import { chat } from './opencode.js';
import { callMcpTool } from './mcp.js';
import { clip } from './util.js';

function addUsage(total, usage) {
  total.in += Number(usage?.in || 0);
  total.out += Number(usage?.out || 0);
}

/**
 * Runs a small tool-calling loop. The final assistant message must still be the
 * JSON reply expected by generateReply(); tools only enrich it with data.
 */
export async function chatWithMcpTools(settings, {
  messages,
  mcpTools,
  mcpByName,
  ...options
}) {
  const conversation = Array.isArray(messages) ? messages.slice() : [];
  const usage = { in: 0, out: 0 };

  for (let round = 0; round < 4; round += 1) {
    const result = await chat(settings, {
      ...options,
      messages: conversation,
      tools: mcpTools,
      toolChoice: 'auto',
      allowEmpty: true,
    });
    addUsage(usage, result.usage);

    if (!result.toolCalls.length) {
      return { ...result, usage };
    }

    conversation.push({
      role: 'assistant',
      content: result.text || '',
      tool_calls: result.toolCalls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments },
      })),
    });

    for (const call of result.toolCalls.slice(0, 3)) {
      let output = '';
      const binding = mcpByName?.[call.name];
      if (!binding) {
        output = 'Инструмент не найден.';
      } else {
        try {
          let args = {};
          try {
            args = call.arguments ? JSON.parse(call.arguments) : {};
          } catch {
            throw new Error('Аргументы инструмента не являются валидным JSON.');
          }
          output = await callMcpTool(binding, args);
        } catch (e) {
          output = `Ошибка инструмента: ${String(e?.message || e)}`;
        }
      }
      conversation.push({
        role: 'tool',
        tool_call_id: call.id,
        content: clip(output, 4000),
      });
    }
  }

  // Force a final answer without tools after the tool budget is exhausted.
  const final = await chat(settings, {
    ...options,
    messages: conversation,
    allowEmpty: true,
  });
  addUsage(usage, final.usage);
  return { ...final, usage };
}
