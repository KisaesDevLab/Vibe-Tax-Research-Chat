// Phase 3 — auth context.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { AuthUser } from '@vibe/shared';
import { api, ApiError } from '../lib/api';
import { useQueryClient } from '@tanstack/react-query';
import { tokenStore } from '../lib/token-store';
import { clearActiveClients } from '../lib/active-client';

/** What POST /api/auth/login and POST /api/auth/sso/exchange both return. */
export interface LoginResponse {
  access_token: string;
  refresh_token: string;
  user: AuthUser;
}

interface AuthCtx {
  user: AuthUser | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  /** Store a session some other call already minted (the SSO hand-off). */
  completeLogin: (r: LoginResponse) => void;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const Ctx = createContext<AuthCtx | undefined>(undefined);

/** The user id an access token names, or null if it cannot be read. */
function tokenSubject(token: string | null): string | null {
  try {
    const part = token?.split('.')[1];
    if (!part) return null;
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
    const sub = (JSON.parse(json) as { sub?: unknown }).sub;
    return typeof sub === 'string' ? sub : null;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const queryClient = useQueryClient();
  // Everything one person loaded goes when the session changes hands: on a
  // shared computer the next person must not be shown the last one's chats.
  const forgetSession = useCallback(() => {
    queryClient.clear();
    clearActiveClients();
  }, [queryClient]);

  const refresh = useCallback(async () => {
    if (!tokenStore.getAccess()) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const me = await api<AuthUser>('/api/auth/me');
      setUser(me);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        tokenStore.clear();
      }
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The session can end without the Sign out button: a refresh that fails (the
  // account was disabled), or another tab signing out or signing someone else
  // in. Either way this tab must stop showing what the last person loaded.
  const userIdRef = useRef<string | null>(null);
  userIdRef.current = user?.id ?? null;
  useEffect(() => {
    const ended = () => {
      forgetSession();
      setUser(null);
    };
    const offCleared = tokenStore.onCleared(ended);
    const onStorage = (e: StorageEvent) => {
      if (e.key !== tokenStore.accessKey) return;
      if (!e.newValue) return ended();
      // A new token: the same person's refresh, or somebody else.
      void api<AuthUser>('/api/auth/me')
        .then((me) => {
          if (me.id !== userIdRef.current) forgetSession();
          setUser(me);
        })
        // A failure here (the network, the server busy) says nothing about
        // whether the session ended: if it did, api() has dropped the tokens
        // and onCleared has run. But the token may be somebody else's, so
        // unless it names the same person this tab forgets what it holds.
        .catch(() => {
          if (tokenSubject(e.newValue) !== userIdRef.current) ended();
        });
    };
    window.addEventListener('storage', onStorage);
    return () => {
      offCleared();
      window.removeEventListener('storage', onStorage);
    };
  }, [forgetSession]);

  const completeLogin = useCallback(
    (r: LoginResponse) => {
      forgetSession();
      tokenStore.set(r.access_token, r.refresh_token);
      setUser(r.user);
    },
    [forgetSession],
  );

  const login = useCallback(
    async (email: string, password: string) => {
      const r = await api<LoginResponse>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
        skipRefresh: true,
      });
      completeLogin(r);
    },
    [completeLogin],
  );

  const logout = useCallback(async () => {
    try {
      await api('/api/auth/logout', {
        method: 'POST',
        body: JSON.stringify({ refresh_token: tokenStore.getRefresh() ?? '' }),
      });
    } catch {
      // ignore
    }
    // Clearing the tokens ends the session here (see onCleared below).
    tokenStore.clear();
  }, []);

  return (
    <Ctx.Provider value={{ user, loading, login, completeLogin, logout, refresh }}>
      {children}
    </Ctx.Provider>
  );
}

export function useAuth(): AuthCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth must be used within <AuthProvider>');
  return v;
}
