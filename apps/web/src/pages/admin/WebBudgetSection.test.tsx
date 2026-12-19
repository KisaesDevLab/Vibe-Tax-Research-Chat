import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../../lib/api', () => ({ api }));

import { WebBudgetSection } from './WebBudgetSection';

const row = (over: Record<string, unknown>) => ({
  is_active: true,
  web_tools_enabled: true,
  searches_per_turn: '10',
  fetches_per_turn: '12',
  ...over,
});

let rows: Array<Record<string, unknown>>;

const patches = () =>
  api.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH');

beforeEach(() => {
  rows = [
    row({ model_id: 'alpha', display_name: 'Alpha' }),
    row({ model_id: 'beta', display_name: 'Beta' }),
    row({ model_id: 'gone', display_name: 'Gone', is_active: false }),
    row({ model_id: 'noweb', display_name: 'NoWeb', web_tools_enabled: false }),
  ];
  api.mockReset();
  api.mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      const id = path.split('/').pop();
      const body = JSON.parse(String(init.body)) as Record<string, number>;
      rows = rows.map((r) =>
        r.model_id === id
          ? {
              ...r,
              ...Object.fromEntries(Object.entries(body).map(([k, v]) => [k, String(v)])),
            }
          : r,
      );
      return undefined;
    }
    if (path === '/api/admin/models') return { models: rows };
    return { key: 'default_model_id', value: 'beta' };
  });
});

function renderSection() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <WebBudgetSection />
    </QueryClientProvider>,
  );
}

describe('WebBudgetSection', () => {
  it('lists active models and makes rows without web tools read-only', async () => {
    renderSection();
    expect(await screen.findByLabelText('Searches per turn for Alpha')).toHaveValue(10);
    expect(screen.getByLabelText('Fetches per turn for Alpha')).toHaveValue(12);
    expect(screen.queryByText('Gone')).not.toBeInTheDocument();
    expect(screen.getByText('NoWeb')).toBeInTheDocument();
    expect(screen.queryByLabelText('Searches per turn for NoWeb')).not.toBeInTheDocument();
  });

  it('saves numbers to the edited model and shows the stored value', async () => {
    renderSection();
    const searches = await screen.findByLabelText('Searches per turn for Alpha');
    fireEvent.change(searches, { target: { value: '25' } });
    fireEvent.click(screen.getByLabelText('Save budget for Alpha'));

    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(patches()).toHaveLength(1);
    const [path, init] = patches()[0]!;
    expect(path).toBe('/api/admin/models/alpha');
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      searches_per_turn: 25,
      fetches_per_turn: 12,
    });
    await waitFor(() => expect(searches).toHaveValue(25));
  });

  it.each(['0', '101', '2.5', ''])('refuses %j', async (value) => {
    renderSection();
    fireEvent.change(await screen.findByLabelText('Searches per turn for Alpha'), {
      target: { value },
    });
    const save = screen.getByLabelText('Save budget for Alpha');
    expect(save).toBeDisabled();
    fireEvent.click(save);
    expect(screen.getByText(/Enter whole numbers from 1 to 100/)).toBeInTheDocument();
    expect(patches()).toHaveLength(0);
  });
});
