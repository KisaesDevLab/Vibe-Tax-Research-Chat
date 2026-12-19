// TP-11 — builds the self-contained archive snapshot for a chat: full
// transcript, citation records, and web-consultation audit trail. The
// returned `piiTexts` are what the PII pass runs over: the messages, then each
// consultation's query and URL, which the model writes and which can repeat a
// client identifier. The caller substitutes the redacted texts back in via
// buildSnapshot's `texts` argument before freezing.
import { and, asc, eq, inArray } from 'drizzle-orm';
import { getDb } from '@vibe/db';
import { messages, primary_source_consultations, type Chat } from '@vibe/db/schema';
import type { ArchiveSnapshot } from '@vibe/db/schema';

export interface SnapshotSource {
  chat: Chat;
  messageTexts: string[]; // one entry per transcript message, pre-redaction
  piiTexts: string[]; // messageTexts, then [query, url] per consultation
  /** `mask` goes over everything else frozen as text: the chat title and the
   *  citation and compliance records. */
  buildSnapshot: (texts: string[], mask?: (text: string) => string) => ArchiveSnapshot;
}

export async function loadSnapshotSource(chat: Chat): Promise<SnapshotSource> {
  const db = getDb();
  const msgs = await db
    .select()
    .from(messages)
    .where(eq(messages.chat_id, chat.id))
    .orderBy(asc(messages.created_at));

  const messageIds = msgs.map((m) => m.id);
  const consultations =
    messageIds.length > 0
      ? await db
          .select()
          .from(primary_source_consultations)
          .where(
            and(
              inArray(primary_source_consultations.message_id, messageIds),
              // A failed call consulted nothing, so it is not a source.
              eq(primary_source_consultations.response_status, 200),
            ),
          )
          // Stable: redaction ids are positional between draft and freeze.
          .orderBy(
            asc(primary_source_consultations.fetched_at),
            asc(primary_source_consultations.id),
          )
      : [];

  const messageTexts = msgs.map((m) => m.content);
  const piiTexts = [...messageTexts, ...consultations.flatMap((c) => [c.query ?? '', c.url ?? ''])];

  const buildSnapshot = (
    texts: string[],
    mask: (text: string) => string = (t) => t,
  ): ArchiveSnapshot => ({
    chat: {
      id: chat.id,
      title: mask(chat.title),
      created_at: chat.created_at.toISOString(),
      updated_at: chat.updated_at.toISOString(),
    },
    messages: msgs.map((m, i) => ({
      role: m.role,
      content: texts[i] ?? m.content,
      created_at: m.created_at.toISOString(),
      authorities: mapStrings(m.authorities ?? undefined, mask),
      compliance_check: mapStrings(m.compliance_check ?? undefined, mask),
    })),
    consultations: consultations.map((c, i) => ({
      tool_name: c.tool_name,
      url: c.url && (texts[msgs.length + i * 2 + 1] ?? c.url),
      query: c.query && (texts[msgs.length + i * 2] ?? c.query),
      domain: c.domain,
      fetched_at: c.fetched_at.toISOString(),
      cited_in_authorities: c.cited_in_authorities,
    })),
    archived_from_version: 1,
  });

  return { chat, messageTexts, piiTexts, buildSnapshot };
}

/** Every string inside a JSON value, passed through `fn`. */
function mapStrings<T>(value: T, fn: (text: string) => string): T {
  if (typeof value === 'string') return fn(value) as T;
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, fn)])) as T;
  }
  return value;
}

// Plain-text projection of a snapshot for FTS. Includes titles and
// transcript bodies (post-redaction) — never raw pre-redaction content.
export function snapshotToText(snapshot: ArchiveSnapshot): string {
  return [snapshot.chat.title, ...snapshot.messages.map((m) => m.content)].join('\n\n');
}
