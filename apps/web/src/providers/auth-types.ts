import type { ToSign } from '@invictus/schemas';

export type Account = {
  /** The account's id: the API's against the real API, the vendor's user id in the sample session. */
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

/** The ways a user may sign in with and add (Google or Telegram only). */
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
      /** Issuer response, kept in memory and sent only to the bound Positions read. Not a credential. */
      positionsBinding?: string;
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
