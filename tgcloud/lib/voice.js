import { api } from 'sdk';
import { APP, estimateCost } from './config.js';
import { recordAiRun } from './dialogs.js';
import { chat, sessionFor } from './opencode.js';
import { clip } from './util.js';

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value)) return new Uint8Array(value);
  return new Uint8Array(0);
}

function bytesToBase64(bytes) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] || 0;
    const b = bytes[i + 1] || 0;
    const c = bytes[i + 2] || 0;
    const n = (a << 16) | (b << 8) | c;
    out += chars[(n >> 18) & 63] + chars[(n >> 12) & 63];
    out += i + 1 < bytes.length ? chars[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? chars[n & 63] : '=';
  }
  return out;
}

function looksLikeAnalysis(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 1500) return true;
  return (
    /\b(the user|user wants|the audio|let me|i need to|i will|i'll|transcrib|speech|reasoning|audio says)\b/i.test(
      t,
    ) ||
    /(пользователь|аудио|запис[ьи]|распозна|расшифров|мне нужно|попробу|слушаю)/i.test(t)
  );
}

export async function transcribeVoice({
  settings,
  message,
  appUserId = 0,
  chatId = 0,
}) {
  const fileId = String(message?.mediaFileId || '');
  if (!fileId) throw new Error('У голосового сообщения нет file_id.');
  const model = settings?.voiceModel || APP.defaultVoiceModel;
  const started = Date.now();

  let bytes;
  try {
    bytes = toBytes(await api.getFileContent(fileId));
  } catch (e) {
    await recordAiRun({
      appUserId,
      chatId,
      kind: 'voice',
      model,
      latencyMs: Date.now() - started,
      ok: false,
      error: e?.description || e?.message || String(e),
    });
    throw e;
  }
  if (!bytes.length) throw new Error('Не удалось скачать голосовое сообщение.');

  const audio = bytesToBase64(bytes);
  let result;
  try {
    result = await chat({ ...settings, opencodeModel: model }, {
      model,
      messages: [
        {
          role: 'system',
          content:
            'Ты — точный транскрайбер речи. Не рассуждай и ничего не объясняй. Верни только распознанный текст.',
        },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Распознай речь в этом голосовом сообщении. Верни только текст на языке речи, без пояснений и без Markdown. Если речи нет, верни пустую строку.',
            },
            {
              type: 'input_audio',
              input_audio: { data: audio, format: 'ogg' },
            },
          ],
        },
      ],
      temperature: 0,
      maxTokens: 1800,
      // mimo otherwise puts the transcript into reasoning_content and leaves
      // content empty, which looked like a failed transcription.
      reasoningEffort: 'none',
      allowEmpty: true,
      sessionId: sessionFor('voice', message.id || fileId),
    });
  } catch (e) {
    await recordAiRun({
      appUserId,
      chatId,
      kind: 'voice',
      model,
      latencyMs: Date.now() - started,
      ok: false,
      error: e?.message || String(e),
    });
    throw e;
  }

  let transcript = String(result.text || '').trim();
  if (!transcript) {
    // Some models still return the transcript in reasoning_content even when
    // reasoning is disabled. Accept it only when it looks like plain text,
    // not like the model's internal analysis.
    const reasoning = String(
      result.raw?.choices?.[0]?.message?.reasoning_content ||
        result.raw?.choices?.[0]?.message?.reasoning ||
        '',
    ).trim();
    if (reasoning && !looksLikeAnalysis(reasoning)) transcript = reasoning;
  }

  if (!transcript) {
    const error = new Error('Модель не вернула текст распознавания.');
    await recordAiRun({
      appUserId,
      chatId,
      kind: 'voice',
      model: result.model || model,
      latencyMs: Date.now() - started,
      ok: false,
      error: error.message,
    });
    throw error;
  }

  await recordAiRun({
    appUserId,
    chatId,
    kind: 'voice',
    model: result.model,
    tokensIn: result.usage?.in || 0,
    tokensOut: result.usage?.out || 0,
    costUsd: estimateCost(result.model, result.usage),
    latencyMs: Date.now() - started,
    ok: true,
  });

  return clip(transcript, 4000);
}
