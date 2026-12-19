// Per-turn web research budget, editable per model.
//
// The budget lives on the `models` row and is sent to Anthropic as each web
// tool's `max_uses`, so a save applies from the next message. It is only sent
// when the model has web tools enabled, so those rows are shown read-only.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DEFAULT_WEB_BUDGET, MAX_WEB_BUDGET_PER_TURN } from '@vibe/shared';
import { api } from '../../lib/api';

interface BudgetModelRow {
  model_id: string;
  display_name: string;
  is_active: boolean;
  web_tools_enabled: boolean;
  // Postgres numeric columns arrive as strings.
  fetches_per_turn: string;
  searches_per_turn: string;
}

/** Whole number from 1 to the ceiling, or null when the text is not one. */
function parseBudget(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const n = Number(text);
  return n >= 1 && n <= MAX_WEB_BUDGET_PER_TURN ? n : null;
}

export function WebBudgetSection() {
  const { data, error } = useQuery<{ models: BudgetModelRow[] }>({
    queryKey: ['admin', 'models'],
    queryFn: () => api('/api/admin/models'),
  });
  const { data: defaultSetting } = useQuery<{ value: string | null }>({
    queryKey: ['admin', 'settings', 'default-model'],
    queryFn: () => api('/api/admin/settings/default_model_id'),
  });
  const defaultId = defaultSetting?.value ?? null;
  const rows = (data?.models ?? [])
    .filter((m) => m.is_active)
    .sort(
      (a, b) =>
        Number(b.model_id === defaultId) - Number(a.model_id === defaultId) ||
        a.display_name.localeCompare(b.display_name),
    );

  return (
    <section className="border border-ink/10 rounded p-6 bg-white max-w-3xl mt-6">
      <h2 className="font-display text-xl mb-2">Web research budget</h2>
      <p className="text-sm text-ink/60 mb-4">
        How many web searches and page fetches a model may make in one chat turn. Raise it if
        answers say they ran out of tool budget. Changes apply from the next message. New models
        start at {DEFAULT_WEB_BUDGET.searches_per_turn} searches and{' '}
        {DEFAULT_WEB_BUDGET.fetches_per_turn} fetches; the maximum is {MAX_WEB_BUDGET_PER_TURN}{' '}
        each. Searches cost about $0.01 apiece, and fetched pages add input tokens.
      </p>
      {error && <div className="text-oxblood text-sm mb-2">{(error as Error).message}</div>}
      {!data && !error && <div className="text-sm text-ink/60">Loading…</div>}
      {data && (
        <ul className="border-t border-ink/10">
          {rows.map((m) => (
            <BudgetRow key={m.model_id} model={m} isDefault={m.model_id === defaultId} />
          ))}
        </ul>
      )}
    </section>
  );
}

function BudgetRow({ model, isDefault }: { model: BudgetModelRow; isDefault: boolean }) {
  const qc = useQueryClient();
  // null = untouched, so the field follows the saved value.
  const [searches, setSearches] = useState<string | null>(null);
  const [fetches, setFetches] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (body: { searches_per_turn: number; fetches_per_turn: number }) =>
      api(`/api/admin/models/${encodeURIComponent(model.model_id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['admin', 'models'] });
      setSearches(null);
      setFetches(null);
    },
  });

  const searchText = searches ?? model.searches_per_turn;
  const fetchText = fetches ?? model.fetches_per_turn;
  const nextSearches = parseBudget(searchText);
  const nextFetches = parseBudget(fetchText);
  const dirty = searchText !== model.searches_per_turn || fetchText !== model.fetches_per_turn;
  const valid = nextSearches !== null && nextFetches !== null;

  function edit(set: (v: string) => void, value: string) {
    save.reset();
    set(value);
  }

  const inputProps = {
    type: 'number',
    min: 1,
    max: MAX_WEB_BUDGET_PER_TURN,
    step: 1,
    disabled: save.isPending,
    className: 'w-20 px-2 py-1 border border-ink/20 rounded font-mono text-sm text-ink',
  } as const;

  return (
    <li className="flex flex-wrap items-end gap-x-4 gap-y-2 py-3 border-b border-ink/5">
      <div className="w-full sm:w-auto sm:flex-1 min-w-0">
        <div className="flex items-center gap-2 text-sm">
          <span>{model.display_name}</span>
          {isDefault && (
            <span className="text-[10px] uppercase tracking-wider bg-moss/15 text-moss px-1.5 py-0.5 rounded">
              default
            </span>
          )}
        </div>
        <div className="font-mono text-xs text-ink/50 break-words">{model.model_id}</div>
      </div>
      {model.web_tools_enabled ? (
        <>
          <label className="text-xs text-ink/50">
            <span className="block mb-1">Searches / turn</span>
            <input
              {...inputProps}
              aria-label={`Searches per turn for ${model.display_name}`}
              value={searchText}
              onChange={(e) => edit(setSearches, e.target.value)}
            />
          </label>
          <label className="text-xs text-ink/50">
            <span className="block mb-1">Fetches / turn</span>
            <input
              {...inputProps}
              aria-label={`Fetches per turn for ${model.display_name}`}
              value={fetchText}
              onChange={(e) => edit(setFetches, e.target.value)}
            />
          </label>
          <button
            onClick={() => {
              if (nextSearches === null || nextFetches === null) return;
              save.mutate({ searches_per_turn: nextSearches, fetches_per_turn: nextFetches });
            }}
            disabled={!dirty || !valid || save.isPending}
            aria-label={`Save budget for ${model.display_name}`}
            className="px-3 py-1.5 bg-ink text-paper rounded text-sm disabled:opacity-50"
          >
            {save.isPending ? 'Saving…' : 'Save'}
          </button>
          {dirty && !valid && (
            <div className="w-full sm:text-right text-oxblood text-xs">
              Enter whole numbers from 1 to {MAX_WEB_BUDGET_PER_TURN}.
            </div>
          )}
          {save.isSuccess && !dirty && (
            <div className="w-full sm:text-right text-moss text-xs">Saved</div>
          )}
          {save.isError && (
            <div className="w-full sm:text-right text-oxblood text-xs">
              Save failed: {(save.error as Error).message}
            </div>
          )}
        </>
      ) : (
        <div className="text-xs text-ink/50">Web tools are off for this model</div>
      )}
    </li>
  );
}
