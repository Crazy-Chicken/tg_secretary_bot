import { fetch } from 'sdk';
import { APP } from './config.js';
import { hashStr } from './util.js';

export class OpenCodeError extends Error {
  constructor(message, { status = 0, code = '', details = '' } = {}) {
    super(message);
    this.name = 'OpenCodeError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function normalizeBaseUrl(input) {
  let base = String(input || APP.defaultBaseUrl).trim();
  if (!base) base = APP.defaultBaseUrl;
  if (!/^https?:\/\//i.test(base)) base = `https://${base}`;
  base = base.replace(/\/+$/, '');
  base = base.replace(/\/chat\/completions$/i, '');
  base = base.replace(/\/models$/i, '');
  base = base.replace(/\/usage$/i, '');
  base = base.replace(/\/openai\/v1$/i, '');
  base = base.replace(/\/v1$/i, '');
  return base;
}

function chatUrl(settings) {
  return `${normalizeBaseUrl(settings?.opencodeBaseUrl)}/openai/v1/chat/completions`;
}

function modelsUrl(settings) {
  return `${normalizeBaseUrl(settings?.opencodeBaseUrl)}/v1/models`;
}

function usageUrl(settings) {
  return `${normalizeBaseUrl(settings?.opencodeBaseUrl)}/v1/usage`;
}

export function sessionFor(kind, id) {
  return `${APP.sessionPrefix}${hashStr(`${kind}:${id}`)}`;
}

function headers(settings, sessionId) {
  const h = {
    Accept: 'application/json',
    'User-Agent': APP.userAgent,
    'x-opencode-session': sessionId || sessionFor('default', 'admin'),
  };
  if (settings?.opencodeApiKey) {
    h.Authorization = `Bearer ${settings.opencodeApiKey}`;
  }
  return h;
}

async function attemptRequest(url, { method = 'GET', settings, sessionId, body } = {}) {
  const h = headers(settings, sessionId);
  if (body !== undefined) h['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetch(url, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw new OpenCodeError('Не удалось связаться с OpenCode. Проверьте интернет и base URL.', {
      code: 'NETWORK',
      details: String(e?.message || e),
    });
  }

  let text = '';
  try {
    text = await res.text();
  } catch {
    text = '';
  }

  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!res.ok) {
    const message =
      data?.error?.message ||
      data?.message ||
      text?.slice(0, 300) ||
      res.statusText ||
      `HTTP ${res.status}`;
    throw new OpenCodeError(String(message), {
      status: res.status,
      code: data?.error?.type || data?.type || '',
      details: text?.slice(0, 800) || '',
    });
  }

  return data;
}

function isRetryable(error) {
  if (!(error instanceof OpenCodeError)) return true;
  if (error.code === 'NETWORK' || !error.status) return true;
  return [408, 425, 429, 500, 502, 503, 504].includes(Number(error.status));
}

async function request(url, options = {}) {
  const maxAttempts = Math.max(1, Number(APP.opencodeMaxAttempts || 5));
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await attemptRequest(url, options);
    } catch (e) {
      lastError = e;
      if (!isRetryable(e) || attempt === maxAttempts) throw e;
      console.warn(
        `OpenCode request failed (attempt ${attempt}/${maxAttempts}): ${e?.message || e}`,
      );
    }
  }

  throw lastError;
}

function contentToText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part?.text) return part.text;
        if (part?.type === 'text' && typeof part?.value === 'string') return part.value;
        return '';
      })
      .join('');
  }
  return '';
}

export async function chat(settings, {
  messages,
  model,
  temperature = 0.3,
  maxTokens = 800,
  sessionId,
  reasoningEffort,
  tools,
  toolChoice,
  allowEmpty = false,
} = {}) {
  if (!settings?.opencodeApiKey) {
    throw new OpenCodeError('API-ключ OpenCode не задан. Откройте «OpenCode» в меню бота.', {
      code: 'NO_KEY',
    });
  }
  if (!Array.isArray(messages) || !messages.length) {
    throw new OpenCodeError('Пустой запрос к модели.', { code: 'EMPTY_PROMPT' });
  }

  const body = {
    model: model || settings.opencodeModel || APP.defaultModel,
    messages,
    temperature,
    stream: false,
  };
  if (maxTokens) body.max_tokens = maxTokens;
  const effort = String(reasoningEffort || '').trim().toLowerCase();
  if (effort && effort !== 'auto') body.reasoning_effort = effort;
  if (Array.isArray(tools) && tools.length) {
    body.tools = tools;
    if (toolChoice) body.tool_choice = toolChoice;
  }

  let data;
  try {
    data = await request(chatUrl(settings), {
      method: 'POST',
      settings,
      sessionId: sessionId || sessionFor('chat', settings.opencodeModel || APP.defaultModel),
      body,
    });
  } catch (e) {
    const canRetry =
      e instanceof OpenCodeError &&
      e.status === 400 &&
      (body.temperature !== undefined || body.max_tokens !== undefined);
    if (!canRetry) throw e;
    const retryBody = { model: body.model, messages: body.messages, stream: false };
    data = await request(chatUrl(settings), {
      method: 'POST',
      settings,
      sessionId: sessionId || sessionFor('chat', body.model),
      body: retryBody,
    });
  }

  const choice = data?.choices?.[0];
  const content = contentToText(choice?.message?.content) || contentToText(choice?.text);
  const toolCalls = (Array.isArray(choice?.message?.tool_calls) ? choice.message.tool_calls : [])
    .map((call) => ({
      id: call?.id || '',
      name: String(call?.function?.name || ''),
      arguments: String(call?.function?.arguments || '{}'),
    }))
    .filter((call) => call.name);
  if (!content.trim() && !toolCalls.length && !allowEmpty) {
    throw new OpenCodeError('Модель вернула пустой ответ.', {
      code: 'EMPTY_RESPONSE',
      details: JSON.stringify(data)?.slice(0, 500) || '',
    });
  }

  const usage = data?.usage || {};
  const input = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
  const output = Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;

  return {
    text: content.trim(),
    model: data?.model || body.model,
    usage: { in: input, out: output },
    toolCalls,
    raw: data,
  };
}

export async function chatStream(settings, {
  messages,
  model,
  temperature = 0.3,
  maxTokens = 800,
  sessionId,
  reasoningEffort,
  tools,
  toolChoice,
  onDelta,
  allowEmpty = false,
} = {}) {
  if (!settings?.opencodeApiKey) {
    throw new OpenCodeError('API-ключ OpenCode не задан. Откройте «OpenCode» в меню бота.', {
      code: 'NO_KEY',
    });
  }
  if (!Array.isArray(messages) || !messages.length) {
    throw new OpenCodeError('Пустой запрос к модели.', { code: 'EMPTY_PROMPT' });
  }

  const body = {
    model: model || settings.opencodeModel || APP.defaultModel,
    messages,
    temperature,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (maxTokens) body.max_tokens = maxTokens;
  const effort = String(reasoningEffort || '').trim().toLowerCase();
  if (effort && effort !== 'auto') body.reasoning_effort = effort;
  if (Array.isArray(tools) && tools.length) {
    body.tools = tools;
    if (toolChoice) body.tool_choice = toolChoice;
  }

  let res;
  try {
    res = await fetch(chatUrl(settings), {
      method: 'POST',
      headers: headers(
        settings,
        sessionId || sessionFor('stream', body.model),
      ),
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new OpenCodeError('Не удалось связаться с OpenCode. Проверьте интернет и base URL.', {
      code: 'NETWORK',
      details: String(e?.message || e),
    });
  }

  if (!res.ok) {
    let text = '';
    try {
      text = await res.text();
    } catch {
      text = '';
    }
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    const message =
      data?.error?.message ||
      data?.message ||
      text?.slice(0, 300) ||
      res.statusText ||
      `HTTP ${res.status}`;
    throw new OpenCodeError(String(message), {
      status: res.status,
      code: data?.error?.type || data?.type || '',
      details: text?.slice(0, 800) || '',
    });
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let reasoning = '';
  let modelName = body.model;
  const usage = { in: 0, out: 0 };
  const calls = [];

  const consume = async (payload) => {
    if (!payload) return;
    let data;
    try {
      data = JSON.parse(payload);
    } catch {
      return;
    }
    if (data.model) modelName = data.model;
    if (data.usage) {
      usage.in =
        Number(data.usage.prompt_tokens ?? data.usage.input_tokens ?? usage.in) || 0;
      usage.out =
        Number(data.usage.completion_tokens ?? data.usage.output_tokens ?? usage.out) ||
        0;
    }
    const choice = data.choices?.[0];
    const delta = choice?.delta || {};
    if (typeof delta.content === 'string' && delta.content) {
      text += delta.content;
      if (typeof onDelta === 'function') {
        try {
          await onDelta(delta.content);
        } catch {
          // UI edits must not break the stream.
        }
      }
    }
    if (typeof delta.reasoning_content === 'string') {
      reasoning += delta.reasoning_content;
    }
    for (const call of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
      const index = Number(call.index ?? calls.length);
      calls[index] = calls[index] || { id: '', name: '', arguments: '' };
      if (call.id) calls[index].id = call.id;
      if (call.function?.name) calls[index].name += call.function.name;
      if (call.function?.arguments) calls[index].arguments += call.function.arguments;
    }
  };

  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '');
      buffer = buffer.slice(index + 1);
      if (line.startsWith('data:')) {
        const payload = line.slice(5).trim();
        if (payload && payload !== '[DONE]') await consume(payload);
      }
      index = buffer.indexOf('\n');
    }
  }
  if (buffer.startsWith('data:')) {
    const payload = buffer.slice(5).trim();
    if (payload && payload !== '[DONE]') await consume(payload);
  }

  const toolCalls = calls
    .filter((call) => call && call.name)
    .map((call) => ({
      id: call.id || '',
      name: call.name,
      arguments: call.arguments || '{}',
    }));
  if (!text.trim() && !toolCalls.length && !allowEmpty) {
    throw new OpenCodeError('Модель вернула пустой ответ.', {
      code: 'EMPTY_RESPONSE',
      details: JSON.stringify({ usage, reasoning: reasoning.slice(0, 200) }),
    });
  }

  return {
    text: text.trim(),
    model: modelName,
    usage,
    toolCalls,
    raw: { stream: true },
  };
}

export async function listModels(settings) {
  const data = await request(modelsUrl(settings), {
    settings,
    sessionId: sessionFor('models', 'admin'),
  });
  const arr = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
  return arr
    .filter((m) => !m.type || m.type === 'chat')
    .map((m) => {
      const cost = m.cost?.text || {};
      const input = Number(cost.input?.price);
      const output = Number(cost.output?.price);
      const modalities = Array.isArray(m.modalities?.input) ? m.modalities.input : [];
      const apiKeys = m.api && typeof m.api === 'object' ? Object.keys(m.api) : [];
      return {
        id: String(m.id || ''),
        name: String(m.name || m.id || ''),
        description: String(m.description || ''),
        input: Number.isFinite(input) ? input : null,
        output: Number.isFinite(output) ? output : null,
        context: Number(m.limit?.context || 0) || 0,
        audio: modalities.some((type) => String(type).startsWith('audio/')),
        image: modalities.some((type) => String(type).startsWith('image/')),
        chatCompletions: apiKeys.includes('chat-completions'),
        training: Boolean(m.go?.training),
        limitedRegions: Boolean(m.go?.limited_regions),
        monthlyUsage: m.go?.monthly_usage?.go ?? null,
      };
    })
    .filter((m) => m.id);
}

export async function getUsage(settings) {
  const data = await request(usageUrl(settings), {
    settings,
    sessionId: sessionFor('usage', 'admin'),
  });
  return data?.usage || data;
}

export async function testConnection(settings) {
  const started = Date.now();
  const result = await chat(settings, {
    messages: [
      { role: 'system', content: 'Отвечай предельно кратко.' },
      { role: 'user', content: 'Напиши одно слово: работает' },
    ],
    temperature: 0,
    maxTokens: 24,
    sessionId: sessionFor('test', String(Date.now())),
  });
  return {
    ...result,
    latencyMs: Date.now() - started,
  };
}
