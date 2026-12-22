// The one way a chat is deleted: rows, uploaded files, audit entry. Used by
// the DELETE route and by the retention job.
import path from 'node:path';
import { rm } from 'node:fs/promises';
import { and, eq, isNull, lt, sql, type SQL } from 'drizzle-orm';
import { getDb } from '@vibe/db';
import { chats, SETTING_KEYS } from '@vibe/db/schema';
import { dataDirs } from '../../config/paths.js';
import { audit } from '../audit.js';
import { logger } from '../logger.js';
import { getSetting } from '../settings-store.js';

export const MIN_RETENTION_DAYS = 30;
export const MAX_RETENTION_DAYS = 3650;

/** Deletes the chat if it also matches `guard`; false when nothing matched. */
export async function deleteChat(
  chatId: string,
  guard: SQL | undefined,
  by: { actor_user_id: string | null; metadata: Record<string, unknown>; ip?: string },
): Promise<boolean> {
  const deleted = await getDb()
    .delete(chats)
    .where(and(eq(chats.id, chatId), guard))
    .returning({ id: chats.id });
  if (deleted.length === 0) return false;
  // The rows cascade; the uploaded files do not. Left behind they would sit on
  // disk, and in every backup, with nothing pointing at them.
  await rm(path.join(dataDirs().attachments, chatId), { recursive: true, force: true }).catch(
    (err) => logger.error({ err, chat_id: chatId }, 'chat files could not be removed'),
  );
  await audit({
    actor_user_id: by.actor_user_id,
    action: 'chat.delete',
    target_type: 'chat',
    target_id: chatId,
    metadata: by.metadata,
    ip: by.ip,
  });
  return true;
}

/**
 * Chats nobody has used for `days`. Sending a message does not touch
 * `chats.updated_at`, so the newest message counts as well: without it a chat
 * in daily use would look as old as its title.
 *
 * Chats opened from a plan are never included: they can be part of the plan's
 * working papers. `mode` is checked too, since it outlives a deleted plan.
 */
function idleFor(days: number): SQL {
  const cutoff = sql`now() - make_interval(days => ${days}::int)`;
  return and(
    lt(chats.updated_at, cutoff),
    isNull(chats.plan_id),
    sql`${chats.mode} IS DISTINCT FROM 'plan'`,
    sql`NOT EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = ${chats.id} AND m.created_at >= ${cutoff})`,
  )!;
}

export async function countIdleChats(days: number): Promise<number> {
  const [row] = await getDb()
    .select({ n: sql<number>`count(*)::int` })
    .from(chats)
    .where(idleFor(days));
  return Number(row?.n ?? 0);
}

/** The configured retention, or null to keep chats for ever (the default). */
export async function chatRetentionDays(): Promise<number | null> {
  const v = await getSetting<unknown>(SETTING_KEYS.CHAT_RETENTION_DAYS);
  // Anything but a whole number in range means "keep": a damaged setting must
  // never delete.
  return typeof v === 'number' &&
    Number.isInteger(v) &&
    v >= MIN_RETENTION_DAYS &&
    v <= MAX_RETENTION_DAYS
    ? v
    : null;
}

/** The daily job. One chat that fails must not stop the rest. */
export async function runChatRetention(): Promise<{ deleted: number; failed: number }> {
  const days = await chatRetentionDays();
  if (days === null) return { deleted: 0, failed: 0 };
  const idle = idleFor(days);
  const rows = await getDb().select({ id: chats.id }).from(chats).where(idle);
  let deleted = 0;
  let failed = 0;
  for (const { id } of rows) {
    try {
      // `idle` again in the DELETE: the chat may have been used since.
      const gone = await deleteChat(id, idle, {
        actor_user_id: null,
        metadata: { reason: 'retention', retention_days: days },
      });
      if (gone) deleted++;
    } catch (err) {
      failed++;
      logger.error({ err, chat_id: id }, 'chat retention: delete failed');
    }
  }
  logger.info({ days, deleted, failed }, 'chat retention done');
  return { deleted, failed };
}
