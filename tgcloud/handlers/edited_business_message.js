import { updateEditedMessage } from '../lib/dialogs.js';

export default async function (message) {
  if (!message?.business_connection_id || !message?.chat?.id || !message?.message_id) return;
  await updateEditedMessage(
    message.business_connection_id,
    message.chat.id,
    message.message_id,
    message,
  );
}
