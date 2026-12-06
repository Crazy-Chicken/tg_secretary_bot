import { api } from 'sdk';
import {
  ADDRESS_FORMS,
  APP,
  EMOJIS,
  LANGUAGES,
  LENGTHS,
  PERIODS,
  TONES,
} from '../lib/config.js';
import { claimAdmin, getSettings, updateSettings } from '../lib/settings.js';
import { clearAdminState, setAdminState } from '../lib/adminstate.js';
import { catchUpExpiredPauses } from '../lib/catchup.js';
import * as D from '../lib/dialogs.js';
import * as F from '../lib/flows.js';
import * as ui from '../lib/ui.js';
import { showScreen } from '../lib/screens.js';
import { clip, errorText, esc, nowSec } from '../lib/util.js';

async function answer(queryId, text = '', showAlert = false) {
  try {
    await api.answerCallbackQuery({
      callback_query_id: queryId,
      ...(text ? { text, show_alert: showAlert } : {}),
    });
  } catch {
    // The callback may already be too old; nothing to do.
  }
}

async function promptText(adminChatId, text, back = 'main', backLabel = 'Отмена') {
  await api.sendMessage({
    chat_id: adminChatId,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: {
      inline_keyboard: [[{ text: backLabel, callback_data: back }]],
    },
  });
}

async function showError(adminChatId, error) {
  await api.sendMessage({
    chat_id: adminChatId,
    text: `⚠️ <b>Ошибка</b>\n\n${esc(errorText(error))}`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [[{ text: '🏠 Меню', callback_data: 'main' }]] },
  });
}

export default async function (query) {
  const data = String(query.data || '');
  const adminChatId = query.message?.chat?.id;
  const messageId = query.message?.message_id;
  const userId = query.from?.id;

  if (!adminChatId || !userId) {
    await answer(query.id, 'Нет доступа', true);
    return;
  }

  const admin = await claimAdmin(userId);
  if (!admin) {
    await answer(query.id, 'Нет доступа', true);
    return;
  }

  // Any button press cancels a pending text-input flow. A flow that needs input
  // sets a new state below.
  await clearAdminState(userId);
  await answer(query.id);

  try {
    await route({ data, adminChatId, messageId, userId });
  } catch (e) {
    console.error('callback route failed', e);
    try {
      await showError(adminChatId, e);
    } catch {
      // ignore
    }
  }
}

async function route({ data, adminChatId, messageId, userId }) {
  const parts = data.split(':');
  const root = parts[0];
  const edit = true;

  if (root === 'noop') return;

  if (root === 'main') {
    await F.sendMainScreen({ adminChatId, messageId, edit });
    await catchUpExpiredPauses({ limit: 1 }).catch(() => {});
    return;
  }

  if (root === 'help') {
    await F.sendHelpScreen({ adminChatId, messageId, edit });
    return;
  }

  if (root === 'ai' && parts[1] === 'toggle') {
    const s = await getSettings();
    await updateSettings({ aiEnabled: !s.aiEnabled });
    await F.sendMainScreen({ adminChatId, messageId, edit });
    return;
  }

  if (root === 'style') {
    const s = await getSettings();
    const action = parts[1] || 'menu';
    if (action === 'menu') {
      await F.sendStyleScreen({ adminChatId, messageId, edit });
      return;
    }
    if (action === 'tone') {
      const screen = ui.choiceScreen({
        title: 'Тон ответов',
        subtitle: 'Как AI должен общаться с собеседниками.',
        current: s.tone,
        options: TONES,
        prefix: 'tone',
        backTo: 'style:menu',
      });
      await showScreen({ chatId: adminChatId, messageId, screen, edit });
      return;
    }
    if (action === 'lang') {
      const screen = ui.choiceScreen({
        title: 'Язык ответов',
        subtitle: '«Язык собеседника» — отвечать на языке последнего сообщения.',
        current: s.language,
        options: LANGUAGES,
        prefix: 'lang',
        backTo: 'style:menu',
      });
      await showScreen({ chatId: adminChatId, messageId, screen, edit });
      return;
    }
    if (action === 'len') {
      const screen = ui.choiceScreen({
        title: 'Длина ответа',
        current: s.replyLength,
        options: LENGTHS,
        prefix: 'len',
        backTo: 'style:menu',
      });
      await showScreen({ chatId: adminChatId, messageId, screen, edit });
      return;
    }
    if (action === 'emoji') {
      const screen = ui.choiceScreen({
        title: 'Эмодзи',
        current: s.emoji,
        options: EMOJIS,
        prefix: 'emoji',
        backTo: 'style:menu',
      });
      await showScreen({ chatId: adminChatId, messageId, screen, edit });
      return;
    }
    if (action === 'addr') {
      const screen = ui.choiceScreen({
        title: 'Обращение',
        current: s.addressForm,
        options: ADDRESS_FORMS,
        prefix: 'addr',
        backTo: 'style:menu',
      });
      await showScreen({ chatId: adminChatId, messageId, screen, edit });
      return;
    }
    if (action === 'sign') {
      await setAdminState(userId, 'await_signature', {});
      await promptText(
        adminChatId,
        `<b>✍️ Подпись</b>\n\nОтправьте текст подписи, которая будет добавляться в конце ответов. Текущая: ${s.signature ? esc(clip(s.signature, 200)) : '<i>нет</i>'}\n\n/cancel — отмена.`,
        'style:menu',
      );
      return;
    }
    if (action === 'instr') {
      await setAdminState(userId, 'await_instructions', {});
      await promptText(
        adminChatId,
        `<b>📌 Инструкции для AI</b>\n\nОтправьте правила: что можно и нельзя обещать, как вести себя, какие темы передавать владельцу. До ${APP.maxInstructionsChars} символов.\n\nТекущие: ${s.instructions ? esc(clip(s.instructions, 500)) : '<i>нет</i>'}\n\n/cancel — отмена.`,
        'style:menu',
      );
      return;
    }
    if (action === 'know') {
      await setAdminState(userId, 'await_knowledge', {});
      await promptText(
        adminChatId,
        `<b>📚 База знаний</b>\n\nОтправьте факты, цены, условия, ссылки и ответы на частые вопросы. До ${APP.maxKnowledgeChars} символов.\n\nТекущая: ${s.knowledge ? esc(clip(s.knowledge, 500)) : '<i>пустая</i>'}\n\n/cancel — отмена.`,
        'style:menu',
      );
      return;
    }
    if (action === 'reset') {
      await updateSettings({
        tone: 'friendly',
        language: 'auto',
        replyLength: 'medium',
        emoji: 'light',
        addressForm: 'auto',
        signature: '',
        instructions: '',
        knowledge: '',
      });
      await F.sendStyleScreen({ adminChatId, messageId, edit });
      return;
    }
  }

  if (root === 'tone' || root === 'lang' || root === 'len' || root === 'emoji' || root === 'addr') {
    const value = parts.slice(1).join(':');
    if (root === 'tone' && TONES[value]) await updateSettings({ tone: value });
    if (root === 'lang' && LANGUAGES[value]) await updateSettings({ language: value });
    if (root === 'len' && LENGTHS[value]) await updateSettings({ replyLength: value });
    if (root === 'emoji' && EMOJIS[value]) await updateSettings({ emoji: value });
    if (root === 'addr' && ADDRESS_FORMS[value]) await updateSettings({ addressForm: value });
    await F.sendStyleScreen({ adminChatId, messageId, edit });
    return;
  }

  if (root === 'work') {
    const s = await getSettings();
    const action = parts[1] || 'menu';
    if (action === 'menu') {
      await F.sendScheduleScreen({ adminChatId, messageId, edit });
      return;
    }
    if (action === 'toggle') {
      await updateSettings({ workHoursEnabled: !s.workHoursEnabled });
      await F.sendScheduleScreen({ adminChatId, messageId, edit });
      return;
    }
    if (action === 'preset') {
      const preset = parts[2];
      if (preset === '9-18') {
        await updateSettings({
          workHoursEnabled: true,
          workStart: '09:00',
          workEnd: '18:00',
          workDays: '1,2,3,4,5',
        });
      } else if (preset === '10-20') {
        await updateSettings({
          workHoursEnabled: true,
          workStart: '10:00',
          workEnd: '20:00',
          workDays: '1,2,3,4,5,6',
        });
      } else if (preset === '24-7') {
        await updateSettings({ workHoursEnabled: false });
      }
      await F.sendScheduleScreen({ adminChatId, messageId, edit });
      return;
    }
    if (action === 'time') {
      await setAdminState(userId, 'await_work_time', {});
      await promptText(
        adminChatId,
        `<b>🕐 Рабочие часы</b>\n\nОтправьте интервал в формате <code>09:00-18:00</code>. Дни недели меняются пресетами.\n\nСейчас: <b>${esc(s.workStart)}–${esc(s.workEnd)}</b>\n\n/cancel — отмена.`,
        'work:menu',
      );
      return;
    }
    if (action === 'days') {
      await setAdminState(userId, 'await_work_days', {});
      await promptText(
        adminChatId,
        `<b>📅 Дни недели</b>\n\nОтправьте номера дней через запятую: <code>1,2,3,4,5</code> (1 — Пн, 7 — Вс).\n\nСейчас: <code>${esc(s.workDays)}</code>`,
        'work:menu',
      );
      return;
    }
    if (action === 'tz') {
      await setAdminState(userId, 'await_timezone', {});
      await promptText(
        adminChatId,
        `<b>🌍 Часовой пояс</b>\n\nОтправьте название, например <code>Europe/Moscow</code>.\n\nСейчас: <code>${esc(s.timezone)}</code>`,
        'work:menu',
      );
      return;
    }
    if (action === 'mode') {
      await updateSettings({ offHoursMode: s.offHoursMode === 'away' ? 'skip' : 'away' });
      await F.sendScheduleScreen({ adminChatId, messageId, edit });
      return;
    }
    if (action === 'away') {
      await setAdminState(userId, 'await_away_text', {});
      await promptText(
        adminChatId,
        `<b>💬 Автоответ в нерабочее время</b>\n\nОтправьте текст, который бот отправит один раз в ${APP.awayCooldownHours} ч на чат.\n\nСейчас: ${esc(clip(s.awayText || '—', 500))}`,
        'work:menu',
      );
      return;
    }
  }

  if (root === 'notif') {
    const s = await getSettings();
    const action = parts[1] || 'menu';
    if (action === 'menu') {
      await F.sendNotificationsScreen({ adminChatId, messageId, edit });
      return;
    }
    if (action === 'limits') {
      await F.sendLimitsScreen({ adminChatId, messageId, edit });
      return;
    }
    if (action === 'pause') {
      const values = [0, 30, 60, 120];
      const index = values.indexOf(Number(s.pauseMinutes));
      const next = values[(index + 1) % values.length];
      await updateSettings({ pauseMinutes: next });
      await F.sendNotificationsScreen({ adminChatId, messageId, edit });
      return;
    }
    if (action === 'esc') await updateSettings({ escalationEnabled: !s.escalationEnabled });
    if (action === 'reply') await updateSettings({ notifyOnAiReply: !s.notifyOnAiReply });
    if (action === 'error') await updateSettings({ notifyOnError: !s.notifyOnError });
    if (action === 'digest') await updateSettings({ autoDigestEnabled: !s.autoDigestEnabled });
    if (action === 'retry') await updateSettings({ autoRetryExpired: !s.autoRetryExpired });
    await F.sendNotificationsScreen({ adminChatId, messageId, edit });
    return;
  }

  if (root === 'lim') {
    const action = parts[1];
    const value = Math.max(0, Number(parts[2] || 0));
    if (action === 'global') await updateSettings({ maxAiCallsPerDay: Math.max(1, value) });
    if (action === 'chat') await updateSettings({ maxAiRepliesPerChatPerDay: Math.max(1, value) });
    if (action === 'pause') await updateSettings({ pauseMinutes: value });
    await F.sendLimitsScreen({ adminChatId, messageId, edit });
    return;
  }

  if (root === 'data') {
    const action = parts[1] || 'menu';
    if (action === 'menu') {
      await F.sendDataScreen({ adminChatId, messageId, edit });
      return;
    }
    if (action === 'ret') {
      const days = Math.max(0, Number(parts[2] || 0));
      await updateSettings({ retentionDays: days });
      await F.sendDataScreen({ adminChatId, messageId, edit });
      return;
    }
    if (action === 'clear') {
      const counts = await D.countsOverview();
      await showScreen({
        chatId: adminChatId,
        messageId,
        screen: ui.confirmClearAll(counts),
        edit,
      });
      return;
    }
    if (action === 'clear2') {
      await D.clearAllDialogData();
      await F.sendDataScreen({ adminChatId, messageId, edit });
      return;
    }
  }

  if (root === 'chats') {
    await F.sendChatsScreen({
      adminChatId,
      messageId,
      page: Number(parts[1] || 0),
      edit,
    });
    await catchUpExpiredPauses({ limit: 1 }).catch(() => {});
    return;
  }

  if (root === 'chat') {
    const action = parts[1] || '';
    const id = Number(parts[2] || parts[1] || 0);
    if (!action || action === 'view' || /^\d+$/.test(action)) {
      await F.sendChatScreen({ adminChatId, messageId, chatId: id, edit });
      return;
    }
    if (action === 'ai') {
      const chat = await D.getChatById(id);
      let enabledNow = false;
      if (chat) {
        enabledNow = !chat.isEnabled;
        await D.updateChat(chat.id, { isEnabled: enabledNow });
      }
      if (enabledNow && chat && Number(chat.pausedUntil || 0) <= nowSec()) {
        const pending = await D.getUnansweredIncoming(id);
        if (pending) {
          await F.runUnreadReply({ adminChatId, chatId: id, force: false });
        }
      }
      await F.sendChatScreen({ adminChatId, messageId, chatId: id, edit });
      return;
    }
    if (action === 'pause') {
      const minutes = Math.max(1, Math.min(10080, Number(parts[3] || 60)));
      await D.updateChat(id, { pausedUntil: nowSec() + minutes * 60 });
      await F.sendChatScreen({ adminChatId, messageId, chatId: id, edit });
      return;
    }
    if (action === 'resume') {
      const chat = await D.getChatById(id);
      await D.updateChat(id, { pausedUntil: 0 });
      if (chat?.isEnabled) {
        const pending = await D.getUnansweredIncoming(id);
        if (pending) {
          await F.runUnreadReply({ adminChatId, chatId: id, force: false });
        }
      }
      await F.sendChatScreen({ adminChatId, messageId, chatId: id, edit });
      return;
    }
    if (action === 'replyunread') {
      await F.runUnreadReply({ adminChatId, chatId: id, force: true });
      await F.sendChatScreen({ adminChatId, messageId, chatId: id, edit });
      return;
    }
    if (action === 'sum') {
      await F.runSummary({ adminChatId, scope: 'chat', chatId: id, period: '7d' });
      return;
    }
    if (action === 'instr') {
      const chat = await D.getChatById(id);
      if (!chat) return;
      await setAdminState(userId, 'await_chat_instructions', { chatId: chat.id });
      await promptText(
        adminChatId,
        `<b>✏️ Инструкция для чата</b>\n\n${esc(chat.title || 'Без имени')}\n\nОтправьте особые правила для этого чата. До ${APP.maxChatInstructionsChars} символов.\n\nСейчас: ${chat.instructions ? esc(clip(chat.instructions, 400)) : '<i>нет</i>'}`,
        `chat:${chat.id}`,
        'Отмена',
      );
      return;
    }
    if (action === 'clear') {
      const chat = await D.getChatById(id);
      if (!chat) return;
      await showScreen({
        chatId: adminChatId,
        messageId,
        screen: ui.confirmClearChat(chat),
        edit,
      });
      return;
    }
    if (action === 'clear2') {
      await D.clearChatHistory(id);
      await F.sendChatScreen({ adminChatId, messageId, chatId: id, edit });
      return;
    }
  }

  if (root === 'stats') {
    await F.sendStatsScreen({
      adminChatId,
      messageId,
      period: PERIODS[parts[1]] ? parts[1] : '24h',
      edit,
    });
    return;
  }

  if (root === 'sum') {
    const action = parts[1] || '';
    if (action === 'menu') {
      await F.sendSummaryMenu({ adminChatId, messageId, edit });
      return;
    }
    if (action === 'run') {
      await F.runSummary({
        adminChatId,
        scope: 'global',
        period: PERIODS[parts[2]] ? parts[2] : '24h',
      });
      return;
    }
    if (action === 'chat') {
      await F.runSummary({
        adminChatId,
        scope: 'chat',
        chatId: Number(parts[2] || 0),
        period: '7d',
      });
      return;
    }
    if (action === 'chat24') {
      await F.runSummary({
        adminChatId,
        scope: 'chat',
        chatId: Number(parts[2] || 0),
        period: '24h',
      });
      return;
    }
  }

  if (root === 'oc') {
    const action = parts[1] || 'menu';
    const s = await getSettings();
    if (action === 'menu') {
      await F.sendOpenCodeScreen({ adminChatId, messageId, edit });
      return;
    }
    if (action === 'key') {
      await setAdminState(userId, 'await_opencode_key', {});
      await promptText(
        adminChatId,
        `<b>🔑 API-ключ OpenCode</b>\n\nОтправьте ключ одним сообщением. Он сохранится в базе бота, а сообщение с ключом я удалю.\n\nКлюч можно создать в <a href="https://opencode.ai/console">OpenCode Console</a> → Account → Personal API keys.\n\n/cancel — отмена.`,
        'oc:menu',
      );
      return;
    }
    if (action === 'base') {
      await setAdminState(userId, 'await_opencode_base', {});
      await promptText(
        adminChatId,
        `<b>🌐 Base URL OpenCode</b>\n\nДля подписки Go: <code>https://opencode.ai/inference/go</code>\nДля pay-as-you-go: <code>https://opencode.ai/inference</code>\n\nСейчас: <code>${esc(s.opencodeBaseUrl)}</code>`,
        'oc:menu',
      );
      return;
    }
    if (action === 'models' || action === 'refresh') {
      await F.sendModelsScreen({
        adminChatId,
        messageId,
        page: Number(parts[2] || 0),
        edit,
      });
      return;
    }
    if (action === 'set') {
      const id = parts.slice(2).join(':');
      if (id && /^[A-Za-z0-9._:/-]{2,80}$/.test(id)) {
        await updateSettings({ opencodeModel: id, lastError: '', lastErrorAt: 0 });
      }
      await F.sendOpenCodeScreen({ adminChatId, messageId, edit });
      return;
    }
    if (action === 'recommend') {
      await updateSettings({ opencodeModel: APP.recommendedModel, lastError: '', lastErrorAt: 0 });
      await F.sendOpenCodeScreen({ adminChatId, messageId, edit });
      return;
    }
    if (action === 'manual') {
      await setAdminState(userId, 'await_model_id', {});
      await promptText(
        adminChatId,
        `<b>✍️ ID модели</b>\n\nОтправьте ID модели OpenCode, например <code>deepseek-v4.1-flash</code>.\n\nСейчас: <code>${esc(s.opencodeModel)}</code>`,
        'oc:menu',
      );
      return;
    }
    if (action === 'delete') {
      await updateSettings({ opencodeApiKey: '', lastError: '', lastErrorAt: 0 });
      await F.sendOpenCodeScreen({ adminChatId, messageId, edit });
      return;
    }
    if (action === 'test') {
      await F.runTest({ adminChatId });
      return;
    }
    if (action === 'usage') {
      await F.sendOpenCodeScreen({ adminChatId, messageId, edit, withUsage: true });
      return;
    }
  }

  if (root === 'adm') {
    const action = parts[1] || '';
    const id = Number(parts[2] || 0);
    if (action === 'reply') {
      await setAdminState(userId, 'await_manual_reply', { chatId: id });
      await promptText(
        adminChatId,
        `<b>✍️ Ответ в чат</b>\n\nОтправьте текст ответа одним сообщением. Он уйдёт от вашего имени, а AI поставит чат на паузу.`,
        `chat:${id}`,
        'Отмена',
      );
      return;
    }
    if (action === 'sum') {
      await F.runSummary({ adminChatId, scope: 'chat', chatId: id, period: '7d' });
      return;
    }
    if (action === 'off') {
      await D.updateChat(id, { isEnabled: false });
      await F.sendChatScreen({ adminChatId, messageId, chatId: id, edit });
      return;
    }
  }

  // Unknown callback: fall back to the main menu.
  await F.sendMainScreen({ adminChatId, messageId, edit });
}
