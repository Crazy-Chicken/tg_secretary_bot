import { chat, chatStream } from './opencode.js';
import { callMcpTool } from './mcp.js';
import { storeArtifact } from './tool-artifacts.js';
import { recordToolCall } from './tool-log.js';
import { clip } from './util.js';

const DEFAULT_MAX_STEPS = 16;
const DEFAULT_MAX_ROUNDS = 8;
const RESULT_CHARS = 6000;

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

function validateArgs(schema, input) {
  if (!schema || schema.type !== 'object') return input;
  const args = { ...(input || {}) };
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const key of required) {
    if (args[key] === undefined || args[key] === null || args[key] === '') {
      throw new Error(`Не хватает обязательного аргумента «${key}».`);
    }
  }
  const properties =
    schema.properties && typeof schema.properties === 'object'
      ? schema.properties
      : {};
  for (const [key, rule] of Object.entries(properties)) {
    let value = args[key];
    if (value === undefined || !rule || typeof rule !== 'object') continue;
    if (rule.type === 'integer' && typeof value === 'string' && /^-?\d+$/.test(value)) {
      value = Number(value);
    } else if (rule.type === 'number' && typeof value === 'string' && value.trim() !== '') {
      value = Number(value);
    } else if (rule.type === 'boolean' && typeof value === 'string') {

      if (value === 'true') value = true;
      else if (value === 'false') value = false;
    }
    if (rule.type === 'integer' && !Number.isInteger(value)) {
      throw new Error(`Аргумент «${key}» должен быть целым числом.`);
    }
    if (
      rule.type === 'number' &&
      ((typeof value === 'string' && value.trim() === '') ||
        !Number.isFinite(Number(value)))
    ) {
      throw new Error(`Аргумент «${key}» должен быть числом.`);
    }
    if (rule.type === 'boolean' && typeof value !== 'boolean') {
      throw new Error(`Аргумент «${key}» должен быть true или false.`);
    }
    if (rule.type === 'string' && typeof value !== 'string') {
      value = String(value);
    }
    if (Array.isArray(rule.enum) && rule.enum.length && !rule.enum.includes(value)) {
      throw new Error(`Аргумент «${key}» имеет недопустимое значение.`);
    }
    args[key] = value;
  }
  return args;
}

function normalizeResult(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text;
    if (typeof value.content === 'string') return value.content;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

async function executeTool(binding, args) {
  if (!binding) throw new Error('Инструмент не найден.');
  if (binding.kind === 'builtin') {
    return normalizeResult(await binding.run(args));
  }
  return callMcpTool(binding, args, { maxChars: RESULT_CHARS });
}

async function requestModel(
  settings,
  options,
  conversation,
  tools,
  { stream = false, onDelta = null } = {},
) {
  if (stream && typeof onDelta === 'function') {
    let streamed = false;
    try {
      return await chatStream(settings, {
        ...options,
        messages: conversation,
        tools,
        toolChoice: 'auto',
        allowEmpty: true,
        onDelta: async (delta) => {
          streamed = true;
          await onDelta(delta);
        },
      });
    } catch (e) {
      // Fall back to a non-streaming call only if nothing was shown yet.
      if (streamed) throw e;
    }
  }
  try {
    return await chat(settings, {
      ...options,
      messages: conversation,
      tools,
      toolChoice: 'auto',
      allowEmpty: true,
    });
  } catch (e) {
    // Some OpenAI-compatible providers reject the tools field entirely. Fall
    // back to a normal completion instead of failing the whole request.
    const text = `${e?.message || ''} ${e?.details || ''}`;
    if (tools?.length && Number(e?.status) === 400 && /tool|function/i.test(text)) {
      const fallback = await chat(settings, {
        ...options,
        messages: conversation,
        allowEmpty: true,
      });
      return { ...fallback, toolsUnsupported: true };
    }
    throw e;
  }
}

/**
 * Generic tool-calling loop. It executes every tool call the model returns,
 * bounded by a step budget, and persists large results as artifacts instead of
 * silently dropping them. The final assistant message must match the caller's
 * expected format (JSON for replies, plain text for the owner assistant).
 */
export async function chatWithTools(settings, {
  messages,
  tools,
  toolByName,
  audit = {},
  onEvent = null,
  onDelta = null,
  stream = false,
  maxSteps = DEFAULT_MAX_STEPS,
  maxRounds = DEFAULT_MAX_ROUNDS,
  ...options
}) {
  const conversation = Array.isArray(messages) ? messages.slice() : [];
  const usage = { in: 0, out: 0 };
  const schemaByName = {};
  for (const tool of tools || []) {
    const name = tool?.function?.name;
    if (name) schemaByName[name] = tool.function.parameters;
  }
  const stepLimit = Math.max(1, Math.min(40, Number(maxSteps) || DEFAULT_MAX_STEPS));
  const roundLimit = Math.max(1, Math.min(20, Number(maxRounds) || DEFAULT_MAX_ROUNDS));
  let steps = 0;

  for (let round = 0; round < roundLimit && steps < stepLimit; round += 1) {
    await emit(onEvent, { type: 'thinking', round: round + 1, step: steps });
    const result = await requestModel(settings, options, conversation, tools, {
      stream,
      onDelta,
    });
    addUsage(usage, result.usage);

    if (result.toolsUnsupported) {
      return { ...result, usage, steps, toolsUnsupported: true };
    }
    if (!result.toolCalls.length) {
      return { ...result, usage, steps };
    }

    const calls = result.toolCalls.map((call, index) => ({
      ...call,
      id: call.id || `call_${round}_${index}_${Date.now()}`,
    }));
    conversation.push({
      role: 'assistant',
      content: result.text || '',
      tool_calls: calls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments },
      })),
    });

    for (const call of calls) {
      // Every tool_call_id needs a matching tool message, even when the step
      // budget is exhausted; otherwise the next request is invalid.
      if (steps >= stepLimit) {
        let skippedArgs = {};
        try {
          skippedArgs = call.arguments ? JSON.parse(call.arguments) : {};
        } catch {
          skippedArgs = {};
        }
        await recordToolCall({
          appUserId: audit.appUserId,
          chatId: audit.chatId,
          context: audit.context,
          toolName: call.name,
          args: skippedArgs,
          result: 'Пропущено: достигнут лимит шагов инструментов.',
          ok: false,
          error: 'step_limit',
          latencyMs: 0,
        });
        await emit(onEvent, {
          type: 'tool_result',
          name: call.name,
          ok: false,
          error: 'step_limit',
          latencyMs: 0,
          preview: 'Пропущено: лимит шагов',
          step: steps,
        });
        conversation.push({
          role: 'tool',
          tool_call_id: call.id,
          content: 'Пропущено: достигнут лимит шагов инструментов.',
        });
        continue;
      }
      steps += 1;

      let args = {};
      let output = '';
      let ok = true;
      let error = '';
      const started = Date.now();
      const binding = toolByName?.[call.name];
      await emit(onEvent, {
        type: 'tool_start',
        name: call.name,
        step: steps,
      });
      try {
        try {
          args = call.arguments ? JSON.parse(call.arguments) : {};
        } catch {
          throw new Error('Аргументы инструмента не являются валидным JSON.');
        }
        if (!args || typeof args !== 'object' || Array.isArray(args)) {
          throw new Error('Аргументы инструмента должны быть JSON-объектом.');
        }
        args = validateArgs(schemaByName[call.name], args);
        output = await executeTool(binding, args);
      } catch (e) {
        ok = false;
        error = String(e?.message || e);
        output = `Ошибка инструмента: ${error}`;
      }

      const fullOutput = output;
      let toolContent = clip(output, RESULT_CHARS);
      if (
        ok &&
        fullOutput.length > RESULT_CHARS &&
        audit.context !== 'business'
      ) {
        const artifactId = await storeArtifact({
          appUserId: audit.appUserId,
          toolName: call.name,
          content: fullOutput,
        });
        if (artifactId) {
          toolContent += `\n\n[Полный результат сохранён как artifact #${artifactId}. Используй artifact_read с id=${artifactId}, чтобы прочитать его.]`;
        }
      }

      await recordToolCall({
        appUserId: audit.appUserId,
        chatId: audit.chatId,
        context: audit.context,
        toolName: call.name,
        args,
        result: ok ? fullOutput : output,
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
        step: steps,
      });
      conversation.push({
        role: 'tool',
        tool_call_id: call.id,
        content: clip(toolContent, 8000),
      });
    }
  }

  // Force a final answer without tools after the budget is exhausted.
  await emit(onEvent, { type: 'thinking', final: true, step: steps });
  conversation.push({
    role: 'system',
    content:
      'Лимит инструментов исчерпан. Не вызывай инструменты. Сформулируй финальный ответ по уже полученным данным.',
  });
  let final;
  if (stream && typeof onDelta === 'function') {
    let streamedFinal = false;
    try {
      final = await chatStream(settings, {
        ...options,
        messages: conversation,
        allowEmpty: true,
        onDelta: async (delta) => {
          streamedFinal = true;
          await onDelta(delta);
        },
      });
    } catch (e) {
      if (streamedFinal) throw e;
      final = await chat(settings, {
        ...options,
        messages: conversation,
        allowEmpty: true,
      });
    }
  } else {
    final = await chat(settings, {
      ...options,
      messages: conversation,
      allowEmpty: true,
    });
  }
  addUsage(usage, final.usage);
  return { ...final, usage, steps };
}

// Backwards-compatible name for older imports.
export const chatWithMcpTools = chatWithTools;
