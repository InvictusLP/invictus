'use client';
import type { ToSign } from '@invictus/contracts';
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

const VendorProvider = dynamic(() => import('./auth-vendor.tsx').then((module) => module.VendorAuth), { ssr: false });
export type Account = {
  /** The vendor's id of the user. */
  id: string;
  /** The name to show: a display name, then a handle, then an email, then a short wallet address. */
  name: string;
  /** `@handle` of the account they signed in with, when it has one. */
  handle: string | null;
  /** The picture of that account, when it has one. */
  picture: string | null;
  /** The first wallet linked to the account, in full. */
  address: string | null;
  /** How they signed in, in words: "Telegram", "Google", "Wallet". */
  method: string;
};

/** The ways a user may sign in with and add (owner, 2026-10-24: Google or Telegram only). */
export const LINKABLE = ['google', 'telegram'] as const;
export type Linkable = (typeof LINKABLE)[number];

/** One way the user can sign in: a wallet, an email, a social account. */
export type SignInMethod = {
  key: string;
  label: string;
  detail: string;
  /** Takes it off the account. Absent for a kind the vendor gives no way to remove. */
  unlink?: () => Promise<unknown>;
};

/**
 * The state of the sign-in. `loading` is the vendor reading a session it may already have. `signIn` opens the vendor's
 * own dialog. `demo` marks a sample account: it reads the mock API's wallets and signs nothing. Entering it through
 * the login popup is available only with the local mock API and does not change the vendor's real session.
 */
export type AuthState =
  | { status: 'loading' }
  | { status: 'signed-out'; signIn: () => void }
  | {
      status: 'signed-in';
      account: Account;
      methods: readonly SignInMethod[];
      link: (method: Linkable) => void;
      signOut: () => Promise<void>;
      /**
       * Makes an embedded wallet of a family with the wallet vendor, in the browser, and gives its vendor id for
       * `POST /v1/me/wallets`. The key never leaves the vendor. Fails when the vendor gives no id: nothing is guessed.
       */
      createWallet: (family: 'evm' | 'solana') => Promise<{ privyWalletId: string }>;
      /**
       * Signs one item of a confirmed operation's plan with the wallet that `item.from` names, in the wallet vendor:
       * the signed bytes for the API, or the hash a linked wallet sent. Only after the plan was checked against the
       * review the user confirmed (`planProblem`); the key never leaves the vendor.
       */
      sign: (item: ToSign) => Promise<Signed>;
      /**
       * Signs a step-up challenge with the embedded wallet at `address`, in the wallet vendor's own prompt: an EVM
       * signature in hex, a Solana one in base58. Only after `challengeProblem` found it to be INVICTUS's own.
       */
      signChallenge: (address: string, text: string) => Promise<string>;
      /** Opens the wallet vendor's own export of the key of the embedded wallet at `address`; the key never reaches the terminal. */
      exportKey: (address: string, family: 'evm' | 'solana') => Promise<void>;
      demo: boolean;
    };

/** What signing one step gives back: its signed bytes, or the hash of what a linked wallet sent itself. */
export type Signed = { bytes: string } | { txHash: string };

const AuthContext = createContext<AuthState>({ status: 'loading' });

/** The demo account signs nothing: the mock API takes a sample for each step, and sends nothing anywhere. */
const signDemo = async (item: ToSign): Promise<Signed> => ({ bytes: `demo-signed-${item.index}` });

/** The demo account signs a challenge with a sample signature; the mock API takes it. */
const signDemoChallenge = async (address: string) => `demo-signature-${address.slice(-6)}`;

/** The demo account's wallets have no key: there is nothing to export. */
const exportDemoKey = async () => {
  throw new Error('The demo account has no key to export.');
};

/** The demo account's wallets are the mock API's: a made wallet is only an id the mock registers. */
let demoWallets = 0;
const createDemoWallet = async () => {
  demoWallets += 1;
  return { privyWalletId: `demo-wallet-${demoWallets}` };
};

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

/** The account of the demo session: the mock API's wallets stand behind it (`mocks/data/portfolio.ts`, Main). */
const DEMO_ACCOUNT: Account = {
  id: 'demo',
  name: 'Trader',
  handle: null,
  picture: null,
  address: '0x7a4e19c3b5d2f8a6e0c4b7d9f1a3e5c7b9d13f2c',
  method: 'wallet',
};
const DEMO_KEY = 'invictus.demo-session';

export function AuthProvider({ children, demoAvailable = false }: { children: ReactNode; demoAvailable?: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const [checked, setChecked] = useState(false);
  const [demo, setDemo] = useState(false);
  const [vendorEnabled, setVendorEnabled] = useState(false);
  const [vendor, setVendor] = useState<AuthState>({ status: 'loading' });
  const [loginRequest, setLoginRequest] = useState(0);
  useEffect(() => {
    const entering = demoAvailable && pathname.replace(/\/$/, '') === routes.demo;
    try {
      if (entering) localStorage.setItem(DEMO_KEY, '1');
      setDemo(demoAvailable && localStorage.getItem(DEMO_KEY) === '1');
      if (localStorage.getItem('invictus.privy-session') === '1') setVendorEnabled(true);
    } catch {
      if (entering) setDemo(true);
    }
    setChecked(true);
    if (entering) router.replace(routes.discover);
  }, [demoAvailable, pathname, router]);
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
      return {
        status: 'signed-in',
        account: DEMO_ACCOUNT,
        methods: [{ key: 'demo', label: 'Wallet', detail: '0x7a4e…3f2c' }],
        link: () => {},
        signOut: signOutDemo,
        createWallet: createDemoWallet,
        sign: signDemo,
        signChallenge: signDemoChallenge,
        exportKey: exportDemoKey,
        demo: true,
      };
    if (vendorEnabled && vendor.status === 'loading') return { status: 'loading' };
    if (vendorEnabled && vendor.status !== 'loading')
      return vendor.status === 'signed-out' ? { ...vendor, signIn } : vendor;
    return { status: 'signed-out', signIn };
  }, [checked, demo, signOutDemo, vendorEnabled, vendor, signIn]);
  return (
    <AuthContext.Provider value={value}>
      <PrivateCache>{children}</PrivateCache>
      <SessionTransition />
      {vendorEnabled && !demo && privyAppId ? (
        <VendorProvider demoAvailable={demoAvailable} loginRequest={loginRequest} onState={acceptVendor} />
      ) : null}
    </AuthContext.Provider>
  );
}
