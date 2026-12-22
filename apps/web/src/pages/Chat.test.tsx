// The composer's failure paths: a question the server refuses must stay on the
// page with a reason, and a view-only account must not be offered a composer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AttachmentCoverage } from '@vibe/shared';
import { clearUnsent } from '../lib/unsent';

const auth = { role: 'user' };
vi.mock('../components/AuthProvider', () => ({
  useAuth: () => ({
    user: { id: 'u1', email: 'a@example.test', role: auth.role },
    logout: vi.fn(),
  }),
}));
import { ChatPage } from './Chat';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

let onSend: () => Response;
let attachments: unknown[];
const calls: Array<{ url: string; method: string }> = [];

beforeEach(() => {
  auth.role = 'user';
  attachments = [];
  calls.length = 0;
  clearUnsent();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url: String(url), method });
      if (url.endsWith('/messages') && method === 'POST') return onSend();
      if (method === 'DELETE') return new Response(null, { status: 204 });
      if (url.endsWith('/attachments')) return json({ attachments });
      if (url.endsWith('/api/config')) return json({ planning_enabled: false });
      if (url.endsWith('/api/chats')) return json({ chats: [] });
      return json({ chat: { id: 'c1', user_id: 'u1', title: 'Depreciation' }, messages: [] });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function open() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/research/c1']}>
        <Routes>
          <Route path="/research/:chatId" element={<ChatPage />} />
          <Route path="/research" element={<div>no chat open</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('sending', () => {
  it.each([
    [402, 'spend_cap_exceeded', /spending limit/],
    [403, 'read_only_role', /can view/],
    [400, 'inactive_model', /switched off/],
  ])('keeps the question and explains a %i %s', async (status, error, text) => {
    onSend = () => json({ error }, status);
    open();
    const box = screen.getByPlaceholderText(/Ask a/);
    fireEvent.change(box, { target: { value: 'What is bonus depreciation?' } });
    fireEvent.click(screen.getByText('Send'));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    await waitFor(() => expect(box).toHaveValue('What is bonus depreciation?'));
  });
});

describe('view-only account', () => {
  it('has no composer, no New button and an explanation', async () => {
    auth.role = 'viewer';
    open();
    expect(await screen.findByText(/view-only/)).toBeInTheDocument();
    expect(screen.queryByText('+ New')).toBeNull();
    expect(screen.queryByText('Rename')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  });
});

describe('attachments', () => {
  const file = (coverage: AttachmentCoverage) => [
    { id: 'a1', filename: 'w2.png', mime_type: 'image/png', size_bytes: 10, coverage },
  ];

  it('warns about a file that cannot be read, and asks before removing it', async () => {
    attachments = file({ state: 'unreadable', used_chars: 0, total_chars: 0 });
    open();
    expect(await screen.findByText(/⚠ cannot be read/)).toBeInTheDocument();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByLabelText('Remove attachment'));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByLabelText('Remove attachment'));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
    confirm.mockRestore();
  });

  it('says how much of a long file is read', async () => {
    attachments = file({ state: 'partial', used_chars: 60_000, total_chars: 240_000 });
    open();
    expect(await screen.findByText(/only first 25% read/)).toBeInTheDocument();
  });
});

describe('deleting a chat', () => {
  it('asks first, then leaves the chat', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    open();
    fireEvent.click(await screen.findByText('Delete'));
    expect(await screen.findByText('no chat open')).toBeInTheDocument();
    expect(calls).toContainEqual({ url: '/api/chats/c1', method: 'DELETE' });
    confirm.mockRestore();
  });
});
