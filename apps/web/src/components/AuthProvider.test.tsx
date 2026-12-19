// A shared computer: what one person loaded must be gone when they sign out.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from './AuthProvider';

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

describe('AuthProvider sign-out', () => {
  it('drops cached data and the stored active client', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { headers: { 'content-type': 'application/json' } })),
    );
    const queryClient = new QueryClient();
    queryClient.setQueryData(['chat', 'a-chat'], { messages: ['private'] });
    sessionStorage.setItem('vibe.active-client.user-a', '{"id":"c","name":"Client"}');
    sessionStorage.setItem('unrelated', 'kept');

    let auth!: ReturnType<typeof useAuth>;
    const Probe = () => {
      auth = useAuth();
      return null;
    };
    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await act(async () => {
      await auth.logout();
    });
    expect(queryClient.getQueryData(['chat', 'a-chat'])).toBeUndefined();
    expect(sessionStorage.getItem('vibe.active-client.user-a')).toBeNull();
    expect(sessionStorage.getItem('unrelated')).toBe('kept');
  });
});
