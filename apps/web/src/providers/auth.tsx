'use client';
import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { LoadingSpinner } from '@/components/ui/loading-spinner.tsx';
import { privyAppId } from '@/lib/env';
import type { AuthState } from './auth-types.ts';

export const preloadSignIn = () => {
  if (privyAppId) void import('./auth-vendor.tsx');
};

const VendorProvider = dynamic(() => import('./auth-vendor.tsx').then((module) => module.VendorAuth), { ssr: false });

export type { Account, AuthState, Linkable, SignInMethod } from './auth-types.ts';
export { LINKABLE } from './auth-types.ts';

const AuthContext = createContext<AuthState>({ status: 'loading' });

/** The sign-in state, in any component under `AuthProvider`. */
export const useAuth = () => useContext(AuthContext);

/** The id of the account signed in, for the keys of its own data, or null without a session. */
export const useAccountId = () => {
  const auth = useContext(AuthContext);
  return auth.status === 'signed-in' ? auth.account.id : null;
};

/** Covers the handoff after login until the new account's first reads settle, without remounting pages. */
function SessionTransition() {
  const account = useAccountId();
  const previous = useRef<string | null>(null);
  const [pending, setPending] = useState(false);
  const [armed, setArmed] = useState(false);
  const fetching = useIsFetching({
    predicate: (query) => query.queryKey[0] === 'me' && query.queryKey[1] === account && query.state.data === undefined,
  });
  const entering = account !== null && account !== previous.current;
  useLayoutEffect(() => {
    previous.current = account;
    setPending(account !== null);
    setArmed(false);
    if (!account) return;
    // Allow the mounted page's query effects to subscribe before deciding that there is nothing to wait for.
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setArmed(true));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [account]);
  useLayoutEffect(() => {
    if (armed && fetching === 0) setPending(false);
  }, [armed, fetching]);
  if (!entering && !pending) return null;
  return (
    <div
      data-session-transition=""
      className="fixed inset-0 z-100 flex flex-col items-center justify-center gap-3 bg-app"
      aria-busy="true"
    >
      <LoadingSpinner label="Preparing your workspace" className="[&_svg]:size-6" />
      <p className="text-fg-soft text-meta">Preparing your workspace</p>
    </div>
  );
}

/**
 * Drops the cached data of every account but the one signed in, the moment the session changes: after a sign-out
 * nothing of the account is left to show, and a second account never sees the first's figures, not even for a frame.
 * Requests of the old account still on their way are cancelled, so a late answer cannot fill the cache again.
 */
function PrivateCache({ children }: { children: ReactNode }) {
  const account = useAccountId();
  const client = useQueryClient();
  useEffect(() => {
    const others = {
      predicate: (query: { queryKey: readonly unknown[] }) =>
        query.queryKey[0] === 'me' && query.queryKey[1] !== account,
    };
    void client.cancelQueries(others);
    client.removeQueries(others);
  }, [account, client]);
  return children;
}

export function AuthProvider({ children }: { children: ReactNode; demoAvailable?: boolean }) {
  const [checked, setChecked] = useState(false);
  const [vendorEnabled, setVendorEnabled] = useState(false);
  const [vendor, setVendor] = useState<AuthState>({ status: 'loading' });
  const [loginRequest, setLoginRequest] = useState(0);
  useEffect(() => {
    try {
      if (localStorage.getItem('invictus.privy-session') === '1') setVendorEnabled(true);
    } catch {
      /* A private browser may deny storage. */
    }
    setChecked(true);
  }, []);
  const signIn = useCallback(() => {
    setVendorEnabled(true);
    setLoginRequest((request) => request + 1);
  }, []);
  const acceptVendor = useCallback((state: AuthState) => {
    setVendor(state);
    try {
      if (state.status === 'signed-in') localStorage.setItem('invictus.privy-session', '1');
      else if (state.status === 'signed-out') localStorage.removeItem('invictus.privy-session');
    } catch {
      /* The current session still works without storage. */
    }
  }, []);
  const value = useMemo<AuthState>(() => {
    if (!checked) return { status: 'loading' };
    if (vendorEnabled && vendor.status === 'loading') return { status: 'loading' };
    if (vendorEnabled && vendor.status !== 'loading')
      return vendor.status === 'signed-out' ? { ...vendor, signIn } : vendor;
    return { status: 'signed-out', signIn };
  }, [checked, vendorEnabled, vendor, signIn]);
  return (
    <AuthContext.Provider value={value}>
      <PrivateCache>{children}</PrivateCache>
      <SessionTransition />
      {vendorEnabled && privyAppId ? <VendorProvider loginRequest={loginRequest} onState={acceptVendor} /> : null}
    </AuthContext.Provider>
  );
}
