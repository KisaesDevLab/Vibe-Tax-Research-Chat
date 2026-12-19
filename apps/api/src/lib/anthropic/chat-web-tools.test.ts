import { beforeEach, describe, expect, it, vi } from 'vitest';

// Event shapes follow Anthropic's server-tools, web-search and web-fetch docs.
type Ev = Record<string, unknown>;
interface Script {
  events: Ev[];
  stop_reason?: string;
  fail?: Error;
}
const scripts: Script[] = [];
const bodies: Array<Record<string, unknown>> = [];

vi.mock('./client.js', () => ({
  getAnthropic: async () => ({
    client: {
      beta: {
        messages: {
          stream: (body: Record<string, unknown>) => {
            bodies.push(structuredClone(body));
            const script = scripts.shift();
            if (!script) throw new Error('test script exhausted');
            return {
              async *[Symbol.asyncIterator]() {
                for (const ev of script.events) yield ev;
                if (script.fail) throw script.fail;
                yield { type: 'message_stop' };
              },
              finalMessage: async () => ({
                stop_reason: script.stop_reason ?? 'end_turn',
                usage: { input_tokens: 10, output_tokens: 5 },
              }),
            };
          },
        },
      },
    },
  }),
}));

const { streamChat, MAX_CONTINUATIONS } = await import('./chat.js');

const IRS = 'https://www.irs.gov/instructions/i709';

function call(index: number, id: string, name: string, input: object, nested = false): Ev[] {
  return [
    {
      type: 'content_block_start',
      index,
      content_block: {
        type: 'server_tool_use',
        id,
        name,
        input: nested ? input : {},
        ...(nested ? { caller: { type: 'code_execution_20260120', tool_id: 'srvtoolu_c' } } : {}),
      },
    },
    ...(nested
      ? []
      : [
          {
            type: 'content_block_delta',
            index,
            delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
          },
        ]),
    { type: 'content_block_stop', index },
  ];
}
function result(index: number, id: string, tool: string, content: unknown): Ev[] {
  return [
    {
      type: 'content_block_start',
      index,
      content_block: { type: `${tool}_tool_result`, tool_use_id: id, content },
    },
    { type: 'content_block_stop', index },
  ];
}
function text(index: number, value: string): Ev[] {
  return [
    { type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index, delta: { type: 'text_delta', text: value } },
    { type: 'content_block_stop', index },
  ];
}
const page = (url: string) => ({
  type: 'web_fetch_result',
  url,
  content: {
    type: 'document',
    title: 'Instructions for Form 709',
    source: { type: 'text', media_type: 'text/plain', data: 'You must file a gift tax return…' },
  },
});

type Out = Record<string, unknown> & { type: string };
async function run(over: Record<string, unknown> = {}, seen: Array<Record<string, unknown>> = []) {
  const out: Out[] = [];
  for await (const ev of streamChat({
    chat_id: 'chat-1',
    user_message: 'Does gift-splitting need a Form 709?',
    system_prompt: 'sys',
    model_id: 'claude-sonnet-4-6',
    attached_skill_ids: ['skill_1'],
    enable_web_tools: true,
    fetches_per_turn: 12,
    searches_per_turn: 10,
    history: [],
    ...over,
  })) {
    out.push(ev as Out);
    seen.push(ev as Out);
  }
  return out;
}
const tool = (body: Record<string, unknown> | undefined, name: string) =>
  (body?.tools as Array<Record<string, unknown>>).find((t) => t.name === name);

beforeEach(() => {
  scripts.length = 0;
  bodies.length = 0;
});

describe('streamChat — server-side web tools', () => {
  it('reports a fetch, pairs its result, and counts it', async () => {
    scripts.push({
      events: [
        ...call(0, 's1', 'web_fetch', { url: IRS }),
        ...result(1, 's1', 'web_fetch', page(IRS)),
        ...text(2, 'Yes.'),
      ],
    });
    const out = await run();
    expect(out.map((e) => e.type)).toEqual([
      'tool_use',
      'tool_result',
      'text_delta',
      'message_stop',
    ]);
    expect(out[0]).toMatchObject({ id: 's1', tool_name: 'web_fetch', input: { url: IRS } });
    expect(out[1]).toMatchObject({
      tool_use_id: 's1',
      status: 'ok',
      sources: [{ url: IRS, title: 'Instructions for Form 709' }],
    });
    expect(out[3]).toMatchObject({ usage: { web_fetch_calls: 1, web_search_calls: 0 } });
  });

  it('reads calls made from code execution, whose input arrives whole', async () => {
    scripts.push({
      events: [
        ...call(0, 's1', 'web_search', { query: 'form 709' }, true),
        ...result(1, 's1', 'web_search', [
          { type: 'web_search_result', url: IRS, title: 'i709', encrypted_content: 'x' },
        ]),
      ],
    });
    const out = await run();
    expect(out[0]).toMatchObject({ tool_name: 'web_search', input: { query: 'form 709' } });
    expect(out[1]).toMatchObject({ status: 'ok', sources: [{ url: IRS, title: 'i709' }] });
  });

  it('surfaces a failed fetch with its error code', async () => {
    scripts.push({
      events: [
        ...call(0, 's1', 'web_fetch', { url: IRS }),
        ...result(1, 's1', 'web_fetch', {
          type: 'web_fetch_tool_result_error',
          error_code: 'url_not_in_prior_context',
        }),
      ],
    });
    expect((await run())[1]).toMatchObject({
      status: 'error',
      error_code: 'url_not_in_prior_context',
      sources: [],
    });
  });

  it('closes a call that never got a result before the answer starts', async () => {
    scripts.push({
      events: [...call(0, 's1', 'web_fetch', { url: IRS }, true), ...text(1, 'Out of budget.')],
    });
    const out = await run();
    expect(out.map((e) => e.type)).toEqual([
      'tool_use',
      'tool_result',
      'text_delta',
      'message_stop',
    ]);
    expect(out[1]).toMatchObject({ status: 'error', error_code: 'no_result' });
  });

  it('prefers the running totals and server counters from message_delta', async () => {
    scripts.push({
      events: [
        ...call(0, 's1', 'web_search', { query: 'q' }),
        ...result(1, 's1', 'web_search', {
          type: 'web_search_tool_result_error',
          error_code: 'unavailable',
        }),
        {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn' },
          usage: {
            input_tokens: 9000,
            output_tokens: 700,
            server_tool_use: { web_search_requests: 0 },
          },
        },
      ],
    });
    expect((await run()).at(-1)).toMatchObject({
      // The search failed, so Anthropic does not bill it.
      usage: { input_tokens: 9000, output_tokens: 700, web_search_calls: 0 },
    });
  });

  it('does not send the old code_execution tool next to the web tools', async () => {
    scripts.push({ events: text(0, 'ok') }, { events: text(0, 'ok') });
    await run({ attached_skill_ids: [] });
    await run({ attached_skill_ids: [], enable_web_tools: false });
    const names = bodies.map((b) => (b.tools as Array<{ name: string }>).map((t) => t.name));
    expect(names).toEqual([['web_fetch', 'web_search'], ['code_execution']]);
  });

  it('puts earlier links in the user message, where web_fetch will accept them', async () => {
    scripts.push({ events: text(0, 'ok') }, { events: text(0, 'ok') });
    const prior_sources = [{ url: IRS, title: 'i709' }];
    await run({ prior_sources });
    await run({ prior_sources, enable_web_tools: false });
    const content = bodies.map((b) => (b.messages as Array<{ content: string }>).at(-1)!.content);
    expect(content[0]).toContain(IRS);
    expect(content[0]!.endsWith('Does gift-splitting need a Form 709?')).toBe(true);
    expect(content[1]).toBe('Does gift-splitting need a Form 709?');
  });
});

describe('streamChat — paused turns', () => {
  const pausedTurn: Script = {
    stop_reason: 'pause_turn',
    events: [
      { type: 'message_start', message: { container: { id: 'cont_1' } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_stop', index: 0 },
      ...text(1, 'Checking. '),
      ...text(5, '\n\n'),
      ...call(2, 's1', 'web_search', { query: 'a' }, true),
      ...result(3, 's1', 'web_search', [
        { type: 'web_search_result', url: IRS, title: 'i709', encrypted_content: 'ENC' },
      ]),
      ...call(4, 's2', 'web_fetch', { url: IRS }),
    ],
  };

  it('sends the paused content back intact and finishes the answer', async () => {
    scripts.push(pausedTurn, {
      events: [...result(0, 's2', 'web_fetch', page(IRS)), ...text(1, 'Yes.')],
    });
    const out = await run();

    expect(bodies).toHaveLength(2);
    const sent = (bodies[1]!.messages as Array<{ role: string; content: unknown }>).at(-1)!;
    expect(sent.role).toBe('assistant');
    // No blank text blocks; streamed input and encrypted_content both survive.
    expect(sent.content).toEqual([
      { type: 'text', text: 'Checking. ' },
      expect.objectContaining({ id: 's1', input: { query: 'a' } }),
      expect.objectContaining({
        type: 'web_search_tool_result',
        content: [expect.objectContaining({ encrypted_content: 'ENC' })],
      }),
      expect.objectContaining({ id: 's2', input: { url: IRS } }),
    ]);
    expect(bodies[1]!.container).toEqual({
      id: 'cont_1',
      skills: [{ type: 'custom', skill_id: 'skill_1' }],
    });

    const texts = out.filter((e) => e.type === 'text_delta').map((e) => e.delta);
    expect(texts).toEqual(['Checking. ', '\n\n', 'Yes.']);
    // The call left pending by the pause is answered by the next response.
    expect(out.filter((e) => e.type === 'tool_result').map((e) => e.status)).toEqual(['ok', 'ok']);
    expect(out.filter((e) => e.type === 'message_stop')).toEqual([
      {
        type: 'message_stop',
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 20,
          output_tokens: 10,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          web_fetch_calls: 1,
          web_search_calls: 1,
        },
      },
    ]);
  });

  it('takes only code-made calls off the budget it resends', async () => {
    scripts.push(pausedTurn, { events: text(0, 'Yes.') });
    await run();
    // The nested search is forgotten by the API; the direct fetch is not.
    expect(tool(bodies[1], 'web_search')?.max_uses).toBe(9);
    expect(tool(bodies[1], 'web_fetch')?.max_uses).toBe(12);
  });

  it('reports the cost so far before a resume that fails', async () => {
    scripts.push(pausedTurn, {
      events: [],
      fail: Object.assign(new Error('400 bad request'), { status: 400 }),
    });
    const seen: Array<Record<string, unknown>> = [];
    await expect(run({}, seen)).rejects.toThrow('400');
    expect(seen.at(-1)).toMatchObject({
      type: 'spent',
      usage: { input_tokens: 10, web_search_calls: 1 },
    });
  });

  it('starts no request after a stop, before or between requests', async () => {
    const stopped = AbortSignal.abort();
    await expect(run({ signal: stopped })).rejects.toThrow();
    expect(bodies).toHaveLength(0);

    const later = new AbortController();
    scripts.push(pausedTurn, { events: text(0, 'Yes.') });
    const stream = streamChat({
      chat_id: 'c',
      user_message: 'q',
      system_prompt: 's',
      model_id: 'm',
      attached_skill_ids: [],
      enable_web_tools: true,
      history: [],
      signal: later.signal,
    });
    await expect(
      (async () => {
        for await (const ev of stream) if (ev.type === 'text_delta') later.abort();
      })(),
    ).rejects.toThrow();
    expect(bodies).toHaveLength(1);
  });

  it('meters a request that dies midway', async () => {
    scripts.push({
      events: [
        {
          type: 'message_start',
          message: { usage: { input_tokens: 800, cache_read_input_tokens: 50 } },
        },
        ...result(0, 's1', 'web_search', []),
        ...text(1, 'x'.repeat(400)),
      ],
      fail: new Error('connection reset'),
    });
    const seen: Array<Record<string, unknown>> = [];
    await expect(run({}, seen)).rejects.toThrow('connection reset');
    expect(seen.at(-1)).toMatchObject({
      type: 'spent',
      usage: {
        input_tokens: 800,
        cache_read_input_tokens: 50,
        output_tokens: 100,
        web_search_calls: 1,
      },
    });
  });

  it('withdraws the calls of a failed attempt before retrying', async () => {
    vi.useFakeTimers();
    try {
      scripts.push(
        {
          events: call(0, 's1', 'web_fetch', { url: IRS }),
          fail: new Error('{"error":{"type":"overloaded_error","message":"busy"}}'),
        },
        { events: text(0, 'Yes.') },
      );
      const done = run();
      await vi.runAllTimersAsync();
      const out = await done;
      expect(out.map((e) => e.type)).toEqual(['tool_use', 'retry', 'text_delta', 'message_stop']);
      expect(out[1]).toMatchObject({ discarded_tool_use_ids: ['s1'] });
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops resuming at the cap and reports the pause', async () => {
    for (let i = 0; i < MAX_CONTINUATIONS + 2; i += 1) scripts.push(pausedTurn);
    const out = await run();
    expect(bodies).toHaveLength(MAX_CONTINUATIONS + 1);
    expect(out.at(-1)).toMatchObject({ type: 'message_stop', stop_reason: 'pause_turn' });
  });

  it('retries a resume that fails before producing text', async () => {
    vi.useFakeTimers();
    try {
      scripts.push(
        pausedTurn,
        { events: [], fail: new Error('{"error":{"type":"overloaded_error","message":"busy"}}') },
        { events: text(0, 'Yes.') },
      );
      const done = run();
      await vi.runAllTimersAsync();
      const texts = (await done).filter((e) => e.type === 'text_delta').map((e) => e.delta);
      expect(texts).toEqual(['Checking. ', '\n\n', 'Yes.']);
      expect(bodies).toHaveLength(3);
      expect(bodies[2]).toEqual(bodies[1]);
    } finally {
      vi.useRealTimers();
    }
  });
});
