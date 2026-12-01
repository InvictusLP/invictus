'use client';
import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import { usePathname, useRouter } from 'next/navigation';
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
import { routes } from '@/lib/routes';
import type { AuthState } from './auth-types.ts';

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

type DemoKit = typeof import('./demo.ts');
/** The sample session's key in storage; empty in a build without the mock, where the bundler folds this to nothing. */
const DEMO_KEY = process.env.NEXT_PUBLIC_MOCK_MODE !== 'false' ? 'invictus.demo-session' : '';
/** The sample session's code, loaded only in a build with the mock: in any other it is not in the bundle at all. */
const loadDemo = (): Promise<DemoKit> =>
  process.env.NEXT_PUBLIC_MOCK_MODE !== 'false'
    ? import('./demo.ts')
    : Promise.reject(new Error('The sample session needs the mock.'));

export function AuthProvider({ children, demoAvailable = false }: { children: ReactNode; demoAvailable?: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const [checked, setChecked] = useState(false);
  const [demo, setDemo] = useState(false);
  const [demoKit, setDemoKit] = useState<DemoKit | null>(null);
  const [vendorEnabled, setVendorEnabled] = useState(false);
  const [vendor, setVendor] = useState<AuthState>({ status: 'loading' });
  const [loginRequest, setLoginRequest] = useState(0);
  useEffect(() => {
    const entering = demoAvailable && pathname.replace(/\/$/, '') === routes.demo;
    try {
      if (entering) localStorage.setItem(DEMO_KEY, '1');
      setDemo(demoAvailable && localStorage.getItem(DEMO_KEY) === '1');
      if (!demoAvailable && localStorage.getItem('invictus.privy-session') === '1') setVendorEnabled(true);
    } catch {
      if (entering) setDemo(true);
    }
    setChecked(true);
    if (entering) router.replace(routes.discover);
  }, [demoAvailable, pathname, router]);
  useEffect(() => {
    if (!demo) return;
    loadDemo().then(setDemoKit, (error: unknown) => {
      // A demo that cannot load must not come back on the next visit before the real sign-in.
      try {
        localStorage.removeItem(DEMO_KEY);
      } catch {
        /* Storage is optional. */
      }
      console.error('The demo session could not be loaded.', error);
      setDemo(false);
    });
  }, [demo]);
  const signIn = useCallback(() => {
    if (demoAvailable) {
      router.push(routes.demo);
      return;
    }
    setVendorEnabled(true);
    setLoginRequest((request) => request + 1);
  }, [demoAvailable, router]);
  const acceptVendor = useCallback((state: AuthState) => {
    setVendor(state);
    try {
      if (state.status === 'signed-in') localStorage.setItem('invictus.privy-session', '1');
      else if (state.status === 'signed-out') localStorage.removeItem('invictus.privy-session');
    } catch {
      /* The current session still works without storage. */
    }
  }, []);
  const signOutDemo = useCallback(async () => {
    try {
      localStorage.removeItem(DEMO_KEY);
    } catch {
      /* Storage is optional. */
    }
    setDemo(false);
  }, []);
  const value = useMemo<AuthState>(() => {
    if (!checked) return { status: 'loading' };
    if (demo)
      return !demoKit
        ? { status: 'loading' }
        : {
            status: 'signed-in',
            account: demoKit.DEMO_ACCOUNT,
            methods: [{ key: 'demo', label: 'Wallet', detail: '0x7a4e…3f2c' }],
            link: () => {},
            signOut: signOutDemo,
            createWallet: demoKit.createDemoWallet,
            sign: demoKit.signDemo,
            signChallenge: demoKit.signDemoChallenge,
            exportKey: demoKit.exportDemoKey,
            demo: true,
          };
    if (vendorEnabled && vendor.status === 'loading') return { status: 'loading' };
    if (vendorEnabled && vendor.status !== 'loading')
      return vendor.status === 'signed-out' ? { ...vendor, signIn } : vendor;
    return { status: 'signed-out', signIn };
  }, [checked, demo, demoKit, signOutDemo, vendorEnabled, vendor, signIn]);
  return (
    <AuthContext.Provider value={value}>
      <PrivateCache>{children}</PrivateCache>
      <SessionTransition />
      {vendorEnabled && !demoAvailable && privyAppId ? (
        <VendorProvider loginRequest={loginRequest} onState={acceptVendor} />
      ) : null}
    </AuthContext.Provider>
  );
}
