import { chat } from './opencode.js';
import { callMcpTool } from './mcp.js';
import { recordToolCall } from './tool-log.js';
import { clip } from './util.js';

function addUsage(total, usage) {
  total.in += Number(usage?.in || 0);
  total.out += Number(usage?.out || 0);
}

async function emit(onEvent, event) {
  if (typeof onEvent !== 'function') return;
  try {
    await onEvent(event);
  } catch {
    // Progress UI must never break the actual tool loop.
  }
}

async function executeTool(binding, args) {
  if (!binding) return 'Инструмент не найден.';
  if (binding.kind === 'builtin') {
    try {
      return await binding.run(args);
    } catch (e) {
      return `Ошибка инструмента: ${String(e?.message || e)}`;
    }
  }
  return callMcpTool(binding, args, { maxChars: 6000 });
}

/**
 * Runs a tool-calling loop. The final assistant message must still be the JSON
 * reply expected by generateReply(); tools only enrich it with data.
 */
export async function chatWithTools(settings, {
  messages,
  tools,
  toolByName,
  audit = {},
  onEvent = null,
  ...options
}) {
  const conversation = Array.isArray(messages) ? messages.slice() : [];
  const usage = { in: 0, out: 0 };

  for (let round = 0; round < 5; round += 1) {
    await emit(onEvent, { type: 'thinking', round: round + 1 });
    const result = await chat(settings, {
      ...options,
      messages: conversation,
      tools,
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

    for (const call of result.toolCalls.slice(0, 4)) {
      let output = '';
      let args = {};
      let ok = true;
      let error = '';
      const started = Date.now();
      const binding = toolByName?.[call.name];
      await emit(onEvent, { type: 'tool_start', name: call.name });
      try {
        try {
          args = call.arguments ? JSON.parse(call.arguments) : {};
        } catch {
          throw new Error('Аргументы инструмента не являются валидным JSON.');
        }
        if (!binding) throw new Error('Инструмент не найден.');
        output = await executeTool(binding, args);
      } catch (e) {
        ok = false;
        error = String(e?.message || e);
        output = `Ошибка инструмента: ${error}`;
      }
      await recordToolCall({
        appUserId: audit.appUserId,
        chatId: audit.chatId,
        context: audit.context,
        toolName: call.name,
        args,
        result: output,
        ok,
        error,
        latencyMs: Date.now() - started,
      });
      await emit(onEvent, {
        type: 'tool_result',
        name: call.name,
        ok,
        error,
        latencyMs: Date.now() - started,
        preview: clip(output, 300),
      });
      conversation.push({
        role: 'tool',
        tool_call_id: call.id,
        content: clip(output, 6000),
      });
    }
  }

  // Force a final answer without tools after the tool budget is exhausted.
  await emit(onEvent, { type: 'thinking' });
  const final = await chat(settings, {
    ...options,
    messages: conversation,
    allowEmpty: true,
  });
  addUsage(usage, final.usage);
  return { ...final, usage };
}

// Backwards-compatible name for older imports.
export const chatWithMcpTools = chatWithTools;
