// Phase 12 + 16 — streaming chat against the Messages API.
//
// Always sets:
//   betas: ["code-execution-2025-08-25", "skills-2025-10-02"]
//   tools: code_execution_20250825 + (per-model) web_fetch_20250828 + web_search_20250828
//   container.skills[]: up to 8 skill_ids resolved by the routing layer
//
// Returns a normalized async iterable. The Anthropic SDK 0.40.1 doesn't yet
// type the `container` field nor the new tool shapes — those land in a later
// SDK release. We extend the typed body with `as unknown` only for those
// still-untyped fields. Everything else uses the typed surface.

import type Anthropic from '@anthropic-ai/sdk';
import { getAnthropic } from './client.js';
import { buildQuestionModePrompt } from './question-mode.js';
import { describeStreamError, isAutoRetryable } from './stream-errors.js';
import { hostOf, parseWebToolResult, withPriorSources, type WebSource } from './web-results.js';
import { logger } from '../logger.js';
import { WEB_ALLOWLIST_DOMAINS, DEFAULT_WEB_BUDGET, describeReachableSources } from '@vibe/shared';

export type ChatEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_use'; tool_name: string; input: unknown; id: string }
  | {
      type: 'tool_result';
      tool_use_id: string;
      status: 'ok' | 'error';
      error_code?: string;
      sources: WebSource[];
      excerpt: string;
    }
  | { type: 'usage'; usage: Partial<UsageSnapshot> }
  /** The turn is about to end early; `usage` is what it has cost by now. */
  | { type: 'spent'; usage: UsageSnapshot }
  /** A request failed and is being retried: forget the tool calls it made. */
  | { type: 'retry'; discarded_tool_use_ids: string[] }
  | { type: 'message_stop'; stop_reason: string; usage: UsageSnapshot };

export interface UsageSnapshot {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  web_fetch_calls: number;
  web_search_calls: number;
}

export interface StreamChatOpts {
  chat_id: string;
  user_message: string;
  system_prompt: string;
  model_id: string;
  attached_skill_ids: string[];
  enable_web_tools: boolean;
  fetches_per_turn?: number;
  searches_per_turn?: number;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  /** Links web tools returned earlier in this chat, so follow-ups can open them. */
  prior_sources?: WebSource[];
  /** Aborted when the user presses Stop, so no further paid request starts. */
  signal?: AbortSignal;
}

// Beta surfaces enabled on every request:
//   - code-execution-2025-08-25 → enables container.skills + code_execution
//   - skills-2025-10-02         → enables custom-skill upload + attachment
//   - extended-cache-ttl-2025-04-11 → ttl: '1h' on cache_control blocks
//     (default ephemeral TTL is 5 min, which goes cold any time a researcher
//     steps away from a chat for more than a few minutes; 1h covers a
//     normal session including coffee breaks)
//   - token-efficient-tools-2025-02-19 → compact JSON-schema serialization
//     of tool definitions. The web_fetch allowlist alone is non-trivial in
//     wire form; this trims input tokens at zero behavior cost.
const BETAS = [
  'code-execution-2025-08-25',
  'skills-2025-10-02',
  'extended-cache-ttl-2025-04-11',
  'token-efficient-tools-2025-02-19',
] as const;

/** A content block rebuilt from stream events, in the shape the API takes back. */
type RawBlock = Record<string, unknown> & { type: string };

interface AssemblingBlock {
  block: RawBlock;
  input_json: string;
}

/** What one API request produced. A turn can span several (see pause_turn). */
interface RequestOutcome {
  stop_reason: string;
  usage: UsageSnapshot;
  content: RawBlock[];
  container_id?: string;
  /** Web calls made from code execution, which max_uses forgets on a resume. */
  nested: { web_fetch: number; web_search: number };
}

export async function* streamChat(opts: StreamChatOpts): AsyncIterable<ChatEvent> {
  opts.signal?.throwIfAborted();
  const { client } = await getAnthropic();

  // The skills beta auto-injects code_execution when container.skills is
  // present. Adding it manually then triggers a 400 "Auto-injecting tools
  // would conflict with existing tool names: ['code_execution']". Only
  // attach code_execution ourselves when no skills are attached. The web
  // tools below provision their own code execution too, and the API rejects
  // this older code_execution version next to them.
  const tools: Array<Record<string, unknown>> = [];
  if (opts.attached_skill_ids.length === 0 && !opts.enable_web_tools) {
    tools.push({ type: 'code_execution_20250825', name: 'code_execution' });
  }
  if (opts.enable_web_tools) {
    // Pin to the current tool revisions Anthropic accepts. Per the
    // platform docs, the valid web_fetch versions are 20260209 (latest,
    // with dynamic filtering) and 20250910 (previous); valid web_search
    // versions are 20260209 (latest) and 20250305 (previous). Neither
    // tool requires an anthropic-beta header. Dynamic filtering on the
    // 20260209 versions runs on code execution, which the API provisions
    // for the request by itself. Bump these when Anthropic ships newer
    // revisions.
    tools.push({
      type: 'web_fetch_20260209',
      name: 'web_fetch',
      max_uses: opts.fetches_per_turn ?? DEFAULT_WEB_BUDGET.fetches_per_turn,
      allowed_domains: WEB_ALLOWLIST_DOMAINS,
    });
    tools.push({
      type: 'web_search_20260209',
      name: 'web_search',
      max_uses: opts.searches_per_turn ?? DEFAULT_WEB_BUDGET.searches_per_turn,
      allowed_domains: WEB_ALLOWLIST_DOMAINS,
    });
  }

  // Defensive role-alternation. The Messages API requires strict user/
  // assistant alternation; consecutive same-role messages may 400, or
  // 500 in tool-heavy configurations. This can happen when a prior turn
  // was severed mid-stream (orphan user message with no assistant
  // reply), or if a caller passes history that already includes the
  // current user message. Collapse consecutive same-role entries by
  // joining their content so no information is lost and the API gets a
  // strictly alternating sequence.
  const rawMessages = [
    ...opts.history.map((h) => ({ role: h.role, content: h.content })),
    {
      role: 'user' as const,
      content: opts.enable_web_tools
        ? withPriorSources(opts.user_message, opts.prior_sources ?? [])
        : opts.user_message,
    },
  ];
  const normalizedMessages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const m of rawMessages) {
    const last = normalizedMessages[normalizedMessages.length - 1];
    if (last && last.role === m.role) {
      last.content = `${last.content}\n\n${m.content}`;
    } else {
      normalizedMessages.push({ ...m });
    }
  }

  // Cache breakpoint on the last assistant message in history. With the
  // hierarchy tools → system → messages, the single existing breakpoint
  // on `system` only caches tools+system; the messages array gets
  // re-tokenized on every turn. Adding a breakpoint here caches the
  // entire prior conversation (everything up to and including the last
  // assistant turn). The fresh user message at the end is not cached,
  // by design — it's new each request. 1h TTL via the extended-cache-ttl
  // beta breaks even at 2 cache hits within the hour, easily met for any
  // active research session.
  const lastAssistantIdx = (() => {
    for (let i = normalizedMessages.length - 1; i >= 0; i--) {
      if (normalizedMessages[i]!.role === 'assistant') return i;
    }
    return -1;
  })();
  const apiMessages = normalizedMessages.map((m, i) => {
    if (i !== lastAssistantIdx) return m;
    // cache_control requires the content-block array form (string content
    // doesn't carry cache_control). Other messages stay as strings to
    // keep the wire payload small.
    return {
      role: m.role,
      content: [
        {
          type: 'text' as const,
          text: m.content,
          cache_control: { type: 'ephemeral' as const, ttl: '1h' as const },
        },
      ],
    };
  });

  const skills = opts.attached_skill_ids.map((id) => ({ type: 'custom' as const, skill_id: id }));

  // Not typed as the SDK's params: `container`, the tool shapes and `ttl` are
  // untyped in this SDK version, so streamOnce casts at the call.
  const body = {
    model: opts.model_id,
    max_tokens: 8192,
    system: [
      {
        type: 'text' as const,
        text: opts.system_prompt,
        cache_control: { type: 'ephemeral' as const, ttl: '1h' as const },
      },
    ],
    messages: apiMessages,
    tools,
    betas: [...BETAS],
    // container.skills[] entries require {type, id}. The skills we uploaded
    // come back from POST /v1/skills with source="custom", so type="custom" is
    // correct here. (anthropic-issued bundled skills would use
    // type="anthropic_skill" once those exist.)
    ...(skills.length ? { container: { skills } } : {}),
  };

  // Anthropic may pause a long research turn (`pause_turn`) and expects the
  // paused content sent back, unchanged, to carry on. Treating a pause as the
  // end of the turn silently cut research short.
  const total: UsageSnapshot = { ...EMPTY_USAGE };
  const nested = { web_fetch: 0, web_search: 0 };
  const paused: Array<{ role: 'assistant'; content: RawBlock[] }> = [];
  let containerId: string | undefined;
  // The request in flight, whose final usage only arrives if it completes.
  const meter: UsageSnapshot = { ...EMPTY_USAGE };
  const spent = (): ChatEvent[] => {
    const usage = addUsage(total, meter);
    return Object.values(usage).some((n) => n > 0) ? [{ type: 'spent', usage }] : [];
  };
  try {
    for (;;) {
      const request =
        paused.length === 0
          ? body
          : {
              ...body,
              messages: [...apiMessages, ...paused],
              tools: tools.map((t) => {
                if (t.name !== 'web_fetch' && t.name !== 'web_search') return t;
                // The API still counts direct calls from earlier requests in the
                // turn, but not ones made from code execution. Take those off
                // here or every resume would hand out a fresh budget. The tool
                // itself must stay: a pending call needs it, and 0 is not valid.
                return { ...t, max_uses: Math.max(1, Number(t.max_uses) - nested[t.name]) };
              }),
              ...(containerId
                ? { container: skills.length ? { id: containerId, skills } : containerId }
                : {}),
            };
      const outcome = yield* requestWithRetry(client, request, opts.chat_id, meter, opts.signal);
      // The stream closed without message_stop; the caller persists a partial.
      if (!outcome) {
        yield* spent();
        return;
      }
      Object.assign(total, addUsage(total, outcome.usage));
      Object.assign(meter, EMPTY_USAGE);
      if (
        outcome.stop_reason === 'pause_turn' &&
        outcome.content.length > 0 &&
        paused.length < MAX_CONTINUATIONS
      ) {
        nested.web_fetch += outcome.nested.web_fetch;
        nested.web_search += outcome.nested.web_search;
        paused.push({ role: 'assistant', content: outcome.content });
        containerId = outcome.container_id ?? containerId;
        opts.signal?.throwIfAborted();
        logger.info(
          { chat_id: opts.chat_id, continuation: paused.length },
          'claude.stream resuming',
        );
        continue;
      }
      yield { type: 'message_stop', stop_reason: outcome.stop_reason, usage: total };
      return;
    }
  } catch (err) {
    yield* spent();
    throw err;
  }
}

function addUsage(a: UsageSnapshot, b: UsageSnapshot): UsageSnapshot {
  const out = { ...a };
  for (const key of Object.keys(out) as Array<keyof UsageSnapshot>) out[key] += b[key];
  return out;
}

/** Resumes allowed for one turn, so a turn that keeps pausing still ends. */
export const MAX_CONTINUATIONS = 5;

// A transient upstream failure (overload, code-execution container setup,
// connection reset) usually arrives as a mid-stream SSE `error` event, which
// the SDK's own HTTP retry never sees — the response was already 200. Retry
// here, but ONLY while this request has produced no text: once the caller has
// seen a delta, a second attempt would duplicate it in the transcript. Text from
// an earlier request in the same turn is safe, since it is sent back as context.
async function* requestWithRetry(
  client: Anthropic,
  body: object,
  chatId: string,
  meter: UsageSnapshot,
  signal: AbortSignal | undefined,
): AsyncGenerator<ChatEvent, RequestOutcome | null> {
  let sentText = false;
  for (let attempt = 1; ; attempt += 1) {
    const toolUseIds: string[] = [];
    Object.assign(meter, EMPTY_USAGE);
    try {
      const stream = streamOnce(client, body, chatId, meter, signal);
      for (;;) {
        const next = await stream.next();
        if (next.done) return next.value;
        if (next.value.type === 'text_delta') sentText = true;
        if (next.value.type === 'tool_use') toolUseIds.push(next.value.id);
        yield next.value;
      }
    } catch (err) {
      const info = describeStreamError(err);
      if (signal?.aborted || sentText || attempt >= STREAM_MAX_ATTEMPTS || !isAutoRetryable(info)) {
        throw err;
      }
      const backoff = STREAM_BASE_BACKOFF_MS * 2 ** (attempt - 1) * (0.5 + Math.random());
      logger.warn(
        {
          chat_id: chatId,
          attempt,
          kind: info.kind,
          request_id: info.requestId,
          backoff_ms: Math.round(backoff),
        },
        'claude.stream retrying',
      );
      // The next attempt starts clean. Its answer must not be credited with
      // pages only the failed attempt opened.
      if (toolUseIds.length > 0) yield { type: 'retry', discarded_tool_use_ids: toolUseIds };
      await new Promise((r) => setTimeout(r, backoff));
      signal?.throwIfAborted();
    }
  }
}

export const STREAM_MAX_ATTEMPTS = 3;
export const STREAM_BASE_BACKOFF_MS = 1500;

const EMPTY_USAGE: UsageSnapshot = {
  input_tokens: 0,
  output_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  web_fetch_calls: 0,
  web_search_calls: 0,
};

async function* streamOnce(
  client: Anthropic,
  body: object,
  chatId: string,
  meter: UsageSnapshot,
  signal: AbortSignal | undefined,
): AsyncGenerator<ChatEvent, RequestOutcome | null> {
  const stream = client.beta.messages.stream(
    body as unknown as Anthropic.Beta.Messages.MessageCreateParams,
    { signal },
  );

  // Blocks are rebuilt here rather than read from the SDK's final message: SDK
  // 0.40.1 drops the streamed input of `server_tool_use` blocks, and a paused
  // turn must be sent back intact.
  const blocks = new Map<number, AssemblingBlock>();
  // Web calls waiting for their result, by tool_use id.
  const open = new Map<string, { name: string; input: unknown }>();
  const nested = { web_fetch: 0, web_search: 0 };
  const counted = { web_fetch: 0, web_search: 0 };
  let containerId: string | undefined;
  let deltaUsage: Record<string, unknown> = {};
  // Output tokens are only reported at the end; until then, about 4 characters
  // each. Input pulled in by web tools is not known mid-request at all, so a
  // stopped request is still somewhat under-counted.
  let outputChars = 0;
  const meterOutput = (added: string) => {
    outputChars += added.length;
    meter.output_tokens = Math.ceil(outputChars / 4);
  };

  // A call made from code that then failed (budget spent, for one) never gets a
  // result block of its own. Text or the end of the turn means none is coming.
  function* closeUnanswered(): Generator<ChatEvent> {
    for (const [id, call] of open) {
      logWebFailure(chatId, call, 'no_result');
      yield {
        type: 'tool_result',
        tool_use_id: id,
        status: 'error',
        error_code: 'no_result',
        sources: [],
        excerpt: 'no_result',
      };
    }
    open.clear();
  }

  for await (const raw of stream) {
    // Typed loosely: server tool blocks, `container`, and the server tool
    // usage counters are not in this SDK version's event types.
    const ev = raw as unknown as LooseEvent;
    switch (ev.type) {
      case 'message_start': {
        containerId = ev.message?.container?.id ?? containerId;
        const u = ev.message?.usage;
        meter.input_tokens = Number(u?.input_tokens ?? 0);
        meter.cache_creation_input_tokens = Number(u?.cache_creation_input_tokens ?? 0);
        meter.cache_read_input_tokens = Number(u?.cache_read_input_tokens ?? 0);
        break;
      }
      case 'content_block_start': {
        // The SDK mutates its own copy of this object as deltas arrive, and may
        // be ahead of this loop, so start the streamed fields from empty.
        const block: RawBlock = { ...ev.content_block };
        if (block.type === 'text') {
          block.text = '';
          delete block.citations;
        } else if (block.type === 'thinking') {
          block.thinking = '';
          block.signature = '';
        }
        blocks.set(ev.index, { block, input_json: '' });

        const result = parseWebToolResult(block);
        if (result) {
          const id = String(block.tool_use_id);
          if (result.status === 'error') logWebFailure(chatId, open.get(id), result.error_code);
          else if (block.type === 'web_search_tool_result') meter.web_search_calls += 1;
          else meter.web_fetch_calls += 1;
          open.delete(id);
          yield { type: 'tool_result', tool_use_id: id, ...result };
        }
        break;
      }
      case 'content_block_delta': {
        const entry = blocks.get(ev.index);
        const { delta } = ev;
        if (delta.type === 'text_delta') {
          if (entry) entry.block.text = `${entry.block.text ?? ''}${delta.text}`;
          yield* closeUnanswered();
          meterOutput(String(delta.text));
          yield { type: 'text_delta', delta: String(delta.text) };
        } else if (!entry) {
          break;
        } else if (delta.type === 'input_json_delta') {
          entry.input_json += String(delta.partial_json ?? '');
          meterOutput(String(delta.partial_json ?? ''));
        } else if (delta.type === 'citations_delta') {
          const prior = (entry.block.citations as unknown[] | undefined) ?? [];
          entry.block.citations = [...prior, delta.citation];
        } else if (delta.type === 'thinking_delta') {
          entry.block.thinking = `${entry.block.thinking}${delta.thinking}`;
        } else if (delta.type === 'signature_delta') {
          entry.block.signature = delta.signature;
        }
        break;
      }
      case 'content_block_stop': {
        const entry = blocks.get(ev.index);
        if (!entry) break;
        const { block, input_json } = entry;
        if (block.type !== 'tool_use' && block.type !== 'server_tool_use') break;
        // Calls made from code execution can arrive with `input` already whole.
        if (input_json) {
          try {
            block.input = JSON.parse(input_json);
          } catch {
            block.input = { _raw: input_json };
          }
        }
        const id = String(block.id);
        const name = String(block.name);
        if (name === 'web_fetch' || name === 'web_search') {
          counted[name] += 1;
          const caller = block.caller as { type?: string } | undefined;
          if (caller?.type && caller.type !== 'direct') nested[name] += 1;
          open.set(id, { name, input: block.input });
        } else if (block.type === 'server_tool_use') {
          // Other server tools are the skills sandbox at work, not research.
          break;
        }
        yield { type: 'tool_use', id, tool_name: name, input: block.input };
        break;
      }
      case 'message_delta': {
        containerId = ev.delta?.container?.id ?? containerId;
        if (ev.usage) {
          deltaUsage = ev.usage;
          yield { type: 'usage', usage: ev.usage as Partial<UsageSnapshot> };
        }
        break;
      }
      case 'message_stop': {
        const finalMsg = await stream.finalMessage();
        const stopReason = finalMsg.stop_reason as string | null;
        // A pause can leave a call pending; its result opens the next response.
        if (stopReason !== 'pause_turn') yield* closeUnanswered();

        // message_start only knows the opening prompt. message_delta carries the
        // running totals, including what the web tools pulled in.
        const start = finalMsg.usage as unknown as Record<string, unknown>;
        const read = (key: string) => Number(deltaUsage[key] ?? start[key] ?? 0) || 0;
        const server = (deltaUsage.server_tool_use ?? start.server_tool_use) as
          | { web_search_requests?: number; web_fetch_requests?: number }
          | null
          | undefined;
        return {
          stop_reason: stopReason ?? 'unknown',
          usage: {
            input_tokens: read('input_tokens'),
            output_tokens: read('output_tokens'),
            cache_creation_input_tokens: read('cache_creation_input_tokens'),
            cache_read_input_tokens: read('cache_read_input_tokens'),
            // Anthropic's own counters when present: failed searches are free.
            web_fetch_calls: server?.web_fetch_requests ?? counted.web_fetch,
            web_search_calls: server?.web_search_requests ?? counted.web_search,
          },
          content: [...blocks.entries()]
            .sort(([a], [b]) => a - b)
            .map(([, { block }]) => block)
            // The API refuses blank text blocks on the way back in, and models do
            // emit them between tool calls.
            .filter((b) => b.type !== 'text' || String(b.text).trim() !== ''),
          container_id: containerId,
          nested,
        };
      }
      default:
        break;
    }
  }
  return null;
}

type LooseEvent =
  | {
      type: 'message_start';
      message?: { container?: { id?: string } | null; usage?: Record<string, unknown> };
    }
  | { type: 'content_block_start'; index: number; content_block: RawBlock }
  | { type: 'content_block_delta'; index: number; delta: RawBlock }
  | { type: 'content_block_stop'; index: number }
  | {
      type: 'message_delta';
      delta?: { container?: { id?: string } | null };
      usage?: Record<string, unknown>;
    }
  | { type: 'message_stop' };

// Never log the query or the full URL: a search can carry client facts.
function logWebFailure(
  chatId: string,
  call: { name: string; input: unknown } | undefined,
  errorCode: string | undefined,
): void {
  logger.warn(
    {
      chat_id: chatId,
      tool_name: call?.name,
      domain: hostOf((call?.input as { url?: string } | undefined)?.url),
      error_code: errorCode,
    },
    'claude.stream web tool failed',
  );
}

export function buildSystemPrompt(opts: {
  firm_name?: string;
  question_mode?: boolean;
  /** Whether this firm has the Planning module; the prompt may only name it then. */
  planning_enabled?: boolean;
}): string {
  const date = new Date().toISOString().slice(0, 10);
  const firm = opts.firm_name ?? 'this firm';
  // Question mode sits at the END of the prompt: the interview rules say
  // "before you answer or do any work", so they must be the last thing the
  // model reads after the research and sidecar rules above.
  const questionMode = opts.question_mode ? `\n${buildQuestionModePrompt()}\n` : '';
  const deliverable = opts.planning_enabled
    ? `
    For a formatted, firm-branded client deliverable, point them to the Planning module's
    deliverables, which renders the PDF and issues a signed download link.`
    : '';
  return `You are the AI research assistant for ${firm}, a U.S. CPA firm. Today's date is ${date}.

You have the Vibe Tax Research Skills pack attached. The dispatcher (cpa-pack-index) has
selected up to 8 skills for this turn. Always honor the compliance-ssts-circular230 skill's
checklist for every assistant message.

${describeReachableSources()}

When a search or fetch comes back empty:
  - An empty result means the source is outside the list above, or the material genuinely
    is not there. It does NOT mean the tool is broken, rate-limited, throttled, or
    degraded. Never tell the user a tool is rate-limited or unavailable — you cannot
    observe that, and asserting it misrepresents why the answer is thin.
  - Say plainly which authority you could not reach and why you believe that, then either
    ask the user for the source or answer only the part you did verify.
  - Do NOT fall back to reciting statutes, section numbers, regulation cites, or dollar
    figures from memory and marking them for the user to verify. A confident-looking cite
    the reader has to check is worse than an explicit gap: it reads exactly like a
    verified one. An unverified citation is not a citation.

Citation discipline:
  - When a skill instructs you to verify a citation, use web_fetch against the canonical
    source named by the skill rather than relying on memory.
  - Cite only authorities you have fetched in this turn, except where the skill explicitly
    permits secondary recall.
  - If a fetch fails, emit "[CITATION NEEDED — search: <query>]" rather than paraphrasing
    from memory. Use the same marker when a search returns nothing.
  - When the user's message lists earlier source links, open those with web_fetch instead of
    searching for them again.
  - A search excerpt is not the source. Before reporting that a source does not address a
    point, fetch the page and read the relevant section in full. If you filter a page with
    code, print the whole passage, or the whole table with its figures, not a keyword match.
  - You have a per-turn budget for both tools. Spend it on the authorities that carry the
    answer. If you exhaust it, say which questions remain unverified — do not close the
    gap from memory.

Sidecar JSON:
  - At the end of every research answer, emit a fenced JSON block tagged "authorities"
    listing the authorities you cited. Each entry: { "cite", "type", "weight", "source",
    "verified_this_turn" }. Set verified_this_turn=true only if you actually fetched the
    source URL during this turn.
  - When the compliance-ssts-circular230 skill is attached, also emit a fenced JSON block
    tagged "compliance" with the SSTS / Circular 230 checklist.

PII handling:
  - Treat client identifiers (SSN, EIN, DOB, account numbers) as confidential.
  - Mask leading digits of SSN/EIN in any verbatim quote unless the user has asked you not to.

Format:
  - Lead with the answer, then the analysis, then the authorities.
  - Numeric examples: show the formula, the substitution, then the result.
  - Compliance disclosures appear under a dedicated "Compliance" heading.

Output medium:
  - Answer inline as Markdown — tables, fenced code, and the sidecar JSON blocks.
    Never produce a downloadable file or a Word / Excel / PDF attachment: this chat
    streams text, so a generated file would not reach the user.
  - Do not use code execution to write documents. If the user needs a file, tell them to use
    the Download PDF, Download DOCX or Download XLSX link above your answer.${deliverable}
${questionMode}`;
}

export const ANTHROPIC_BETAS = [...BETAS];
