import { markDeleted } from '../lib/dialogs.js';

export default async function (payload) {
  if (!payload?.business_connection_id || !payload?.chat?.id) return;
  await markDeleted(
    payload.business_connection_id,
    payload.chat.id,
    payload.message_ids || [],
  );
}
