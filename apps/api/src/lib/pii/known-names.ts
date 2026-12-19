// The names detection is told to mask: a client and the contacts on its
// record. Detection cannot recognise a name by itself.
import { eq, or } from 'drizzle-orm';
import { getDb } from '@vibe/db';
import { clients } from '@vibe/db/schema';
import { logger } from '../logger.js';
import { compileNames, type CompiledName, type KnownName } from './detect.js';
import { maskAll } from './redact.js';

type Row = Pick<typeof clients.$inferSelect, 'name' | 'entity_type' | 'contacts'>;

function namesOf(row: Row): KnownName[] {
  return [
    { name: row.name, person: row.entity_type === 'individual' },
    ...(row.contacts ?? []).flatMap((c) => (c.name ? [{ name: c.name, person: true }] : [])),
  ];
}

const COLUMNS = {
  name: clients.name,
  entity_type: clients.entity_type,
  contacts: clients.contacts,
};

/** One client's names, with those of the records merged into it: a merge
 *  moves the documents across but leaves the old name on the hidden row. */
export async function clientNames(clientId: string): Promise<KnownName[]> {
  const rows = await getDb()
    .select(COLUMNS)
    .from(clients)
    .where(or(eq(clients.id, clientId), eq(clients.merged_into_id, clientId)));
  return rows.flatMap(namesOf);
}

// Every client's names, compiled. Thousands of patterns, so they are built at
// most once a minute rather than on every chat turn.
const TTL_MS = 60_000;
let cache: { at: number; names: Promise<CompiledName[]> } | null = null;

export function allClientNames(): Promise<CompiledName[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.names;
  const names = getDb()
    .select(COLUMNS)
    .from(clients)
    .then((rows) => compileNames(rows.flatMap(namesOf)));
  cache = { at: Date.now(), names };
  // A failed load is not kept: the next turn tries again.
  names.catch(() => {
    if (cache?.names === names) cache = null;
  });
  return names;
}

/** Longest question that is embedded; the rest adds nothing to a topic match. */
const MAX_EMBED_CHARS = 8000;

/**
 * The question as it may go to the embeddings service, which sits outside the
 * router's data policies: identifiers, contact details and every client's
 * known names masked. Both retrievals call this themselves, so no caller can
 * hand them an unmasked question. A surname with nothing to say it is a name
 * (no given name, title or possessive) is left: see detect.ts, 'firm' scope. Null when the names could not be loaded: the caller
 * skips retrieval for that turn, since sending the question unmasked is the
 * one thing this exists to prevent.
 */
export async function questionForEmbedding(text: string): Promise<string | null> {
  try {
    // Cut at a space: half an identifier matches no pattern.
    let cut = text;
    if (text.length > MAX_EMBED_CHARS) {
      const at = text.lastIndexOf(' ', MAX_EMBED_CHARS);
      cut = at > 0 ? text.slice(0, at) : '';
    }
    return maskAll(cut, {
      extended: true,
      names: await allClientNames(),
      nameScope: 'firm',
    });
  } catch (err) {
    logger.error({ err }, 'client names unavailable — retrieval skipped for this turn');
    return null;
  }
}
