// SSO hand-off on the login page: a `#sso_code` fragment is read once,
// scrubbed from the URL, exchanged for a session, and never rendered.
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const apiMock = vi.fn();
vi.mock('../lib/api', () => ({
  api: (...args: unknown[]) => apiMock(...args),
  apiFetch: vi.fn(),
  apiUrl: (p: string) => `/${p.replace(/^\//, '')}`,
  authedFetch: vi.fn(),
  SPA_BASE_PATH: '',
}));

const completeLogin = vi.fn();
const login = vi.fn();
vi.mock('../components/AuthProvider', () => ({
  useAuth: () => ({
    user: null,
    loading: false,
    login,
    completeLogin,
    logout: vi.fn(),
    refresh: vi.fn(),
  }),
}));

// The package panel is exercised in its own repo; here it just has to render its children
// (and say which loginError it was given). The login-error helpers are the real ones.
vi.mock('@kisaesdevlab/vibe-auth/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kisaesdevlab/vibe-auth/react')>()),
  LoginPanel: ({
    children,
    loginError,
  }: {
    children?: React.ReactNode;
    loginError?: string | null;
  }) => (
    <div data-testid="login-panel" data-login-error={String(loginError)}>
      {children}
    </div>
  ),
}));

import { LoginPage, parseSsoCode, ssoStartErrorMessage } from './Login';

function renderLogin(props: { breakglass?: boolean } = {}) {
  return render(
    <MemoryRouter>
      <LoginPage {...props} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  apiMock.mockReset();
  completeLogin.mockReset();
  login.mockReset();
  window.history.replaceState(null, '', '/login');
});

describe('parseSsoCode', () => {
  it('reads sso_code off a fragment and ignores everything else', () => {
    expect(parseSsoCode('#sso_code=abc')).toBe('abc');
    expect(parseSsoCode('sso_code=a%20b&x=1')).toBe('a b');
    expect(parseSsoCode('#other=1')).toBeNull();
    expect(parseSsoCode('')).toBeNull();
    expect(parseSsoCode('#sso_code=')).toBeNull();
  });
});

describe('?vibe_auth_error= (vibe-auth 1.0.30)', () => {
  it('maps idp_unreachable to its own message and any other code to a generic one', () => {
    expect(ssoStartErrorMessage('?vibe_auth_error=idp_unreachable')).toMatch(
      /identity provider could not be reached/,
    );
    expect(ssoStartErrorMessage('?vibe_auth_error=something_new')).toBe(
      'Single sign-on could not start. Please try again.',
    );
    expect(ssoStartErrorMessage('?reset=ok')).toBeNull();
    expect(ssoStartErrorMessage('')).toBeNull();
  });

  it('shows the message once, outside the panel, and starts nothing', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/api/setup/status') return { admin_exists: true };
      throw new Error(`unexpected ${path}`);
    });
    window.history.replaceState(null, '', '/login?vibe_auth_error=idp_unreachable');
    renderLogin();
    expect(screen.getAllByText(/identity provider could not be reached/)).toHaveLength(1);
    expect(screen.getByTestId('login-panel')).toHaveAttribute('data-login-error', 'null');
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('/api/setup/status', expect.anything()),
    );
    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(window.location.pathname + window.location.search).toBe(
      '/login?vibe_auth_error=idp_unreachable',
    );
  });
});

describe('LoginPage SSO landing', () => {
  it('exchanges the code, stores the session, and scrubs the fragment', async () => {
    const session = {
      access_token: 'a',
      refresh_token: 'r',
      user: { id: 'u1', email: 'p@f.test', role: 'user' },
    };
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/api/setup/status') return { admin_exists: true };
      if (path === '/api/auth/sso/exchange') return session;
      throw new Error(`unexpected ${path}`);
    });
    window.history.replaceState(null, '', '/login#sso_code=one-time-code');
    renderLogin();
    expect(window.location.hash).toBe('');
    expect(screen.getByText('Completing sign-in…')).toBeInTheDocument();
    await waitFor(() => expect(completeLogin).toHaveBeenCalledWith(session));
    expect(apiMock).toHaveBeenCalledWith('/api/auth/sso/exchange', {
      method: 'POST',
      body: JSON.stringify({ code: 'one-time-code' }),
      skipRefresh: true,
    });
    expect(document.body.textContent).not.toContain('one-time-code');
  });

  it('a spent code falls back to the sign-in form with a plain explanation', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/api/setup/status') return { admin_exists: true };
      throw new Error('invalid_or_expired_code');
    });
    window.history.replaceState(null, '', '/login#sso_code=stale');
    renderLogin();
    await waitFor(() =>
      expect(screen.getByText(/expired or was already used/)).toBeInTheDocument(),
    );
    expect(screen.getByTestId('login-panel')).toBeInTheDocument();
    expect(completeLogin).not.toHaveBeenCalled();
  });

  it('without a fragment the ordinary form renders inside the panel', async () => {
    apiMock.mockResolvedValue({ admin_exists: true });
    renderLogin();
    expect(screen.getByText('Sign in to continue.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('/api/setup/status', { skipRefresh: true }),
    );
    expect(apiMock).not.toHaveBeenCalledWith('/api/auth/sso/exchange', expect.anything());
  });
});

// The Appliance prints only "username: vibe-breakglass". An <input type="email">
// would make the browser refuse that before any request is sent.
describe('LoginPage break-glass identifier', () => {
  it('the identifier field takes the bare username and submits it as typed', async () => {
    apiMock.mockResolvedValue({ admin_exists: true });
    login.mockResolvedValue(undefined);
    const { container } = renderLogin({ breakglass: true });
    expect(screen.getByText('Email or username')).toBeInTheDocument();
    const id = container.querySelector('input[autocomplete="username"]') as HTMLInputElement;
    expect(id.type).toBe('text');
    expect(container.querySelector('input[type="email"]')).toBeNull();

    fireEvent.change(id, { target: { value: 'vibe-breakglass' } });
    fireEvent.change(container.querySelector('input[type="password"]')!, {
      target: { value: 'emergency-pass' },
    });
    expect(container.querySelector('form')!.checkValidity()).toBe(true);
    fireEvent.submit(container.querySelector('form')!);
    await waitFor(() => expect(login).toHaveBeenCalledWith('vibe-breakglass', 'emergency-pass'));
  });
});
