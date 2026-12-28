'use client';

import type { ToSign } from '@invictus/schemas';
import {
  PrivyProvider,
  type User,
  useCreateWallet,
  useExportWallet,
  usePrivy,
  useSignMessage,
  useSignTransaction,
  useWallets,
} from '@privy-io/react-auth';
import {
  toSolanaWalletConnectors,
  useCreateWallet as useCreateSolanaWallet,
  useExportWallet as useExportSolanaWallet,
  useSignMessage as useSignSolanaMessage,
  useSignTransaction as useSignSolanaTransaction,
  useWallets as useSolanaWallets,
} from '@privy-io/react-auth/solana';
import { base58 } from '@scure/base';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '@/api';
import { notices } from '@/components/ui/toast';
import { privyAppId, turnstileSiteKey } from '@/lib/env';
import { closeSession, openSession } from './api-session';

/** Who is signed in, as the top bar shows them. Every field comes from the account the vendor returned. */
import type { Account, AuthState, Linkable, Signed, SignInMethod } from './auth-types.ts';

type BridgeProps = { loginRequest: number; onState: (state: AuthState) => void };

const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

const METHOD: Record<string, string> = {
  wallet: 'Wallet',
  telegram: 'Telegram',
  google_oauth: 'Google',
  twitter_oauth: 'X',
  discord_oauth: 'Discord',
  apple_oauth: 'Apple',
  email: 'Email',
};

/**
 * The account to show for a vendor user. The first account that has a picture and a name wins, in the order a person
 * is most recognisable by: X, Telegram, Discord, Google, Apple, then an email, then a wallet.
 */
function accountOf(user: User): Account {
  const handle =
    (user.twitter?.username && `@${user.twitter.username}`) ||
    (user.telegram?.username && `@${user.telegram.username}`) ||
    (user.discord?.username && `@${user.discord.username}`) ||
    null;
  const address = user.wallet?.address ?? null;
  const name =
    user.twitter?.name ||
    [user.telegram?.firstName, user.telegram?.lastName].filter(Boolean).join(' ') ||
    user.google?.name ||
    handle ||
    user.google?.email ||
    user.apple?.email ||
    user.email?.address ||
    (address ? short(address) : 'Account');
  const first = user.linkedAccounts[0]?.type;
  return {
    id: user.id,
    name,
    handle,
    picture: user.twitter?.profilePictureUrl || user.telegram?.photoUrl || null,
    address,
    method: (first && METHOD[first]) || 'Account',
  };
}

type Privy = ReturnType<typeof usePrivy>;

/**
 * The INVICTUS session behind a vendor sign-in. Each sign-in opens a new one (never one a cookie already holds), and
 * a sign-in the API refuses is undone at the vendor: nobody is shown signed in without a session. `id` is the API's
 * account id, which keys every cached read of the account.
 */
function useApiSession({ ready, authenticated, user, getAccessToken, logout }: Privy) {
  const [account, setAccount] = useState<{ vendorId: string; id: string; positionsBinding?: string } | null>(null);
  const operation = useRef<AbortController | null>(null);
  const vendor = useRef({ getAccessToken, logout });
  const userId = ready && authenticated && user ? user.id : null;
  useLayoutEffect(() => {
    vendor.current = { getAccessToken, logout };
  }, [getAccessToken, logout]);
  useLayoutEffect(() => {
    setAccount(null);
    if (userId === null) return;
    const controller = new AbortController();
    operation.current = controller;
    openSession(() => vendor.current.getAccessToken(), turnstileSiteKey, controller.signal).then(
      (opened) => {
        if (controller.signal.aborted) return;
        setAccount({
          vendorId: userId,
          id: opened.id,
          ...(opened.positionsBinding ? { positionsBinding: opened.positionsBinding } : {}),
        });
      },
      (cause: unknown) => {
        if (controller.signal.aborted) return;
        const reason = cause instanceof ApiError ? (cause.reason ?? cause.message) : (cause as Error).message;
        notices.actionFailed('Sign-in failed', reason);
        void vendor.current.logout();
      },
    );
    return () => controller.abort();
  }, [userId]);
  const ended = useCallback(async () => {
    operation.current?.abort();
    setAccount(null);
    await closeSession().catch(() => notices.actionFailed('Sign-out', 'The session may still be open.'));
    await logout();
  }, [logout]);
  const active = account?.vendorId === userId ? account : null;
  const accountId = active?.id ?? null;
  const positionsBinding = active?.positionsBinding;
  return useMemo(() => ({ accountId, positionsBinding, signOut: ended }), [accountId, positionsBinding, ended]);
}

/** Every way the user can sign in, each with the call that removes it. */
function methodsOf(user: User, privy: Privy): SignInMethod[] {
  return user.linkedAccounts.flatMap((linked): SignInMethod[] => {
    switch (linked.type) {
      case 'wallet':
        return [
          {
            key: `wallet:${linked.address}`,
            label: linked.chainType === 'solana' ? 'Solana wallet' : 'EVM wallet',
            detail: short(linked.address),
            unlink: () => privy.unlinkWallet(linked.address),
          },
        ];
      case 'email':
        return [
          {
            key: `email:${linked.address}`,
            label: 'Email',
            detail: linked.address,
            unlink: () => privy.unlinkEmail(linked.address),
          },
        ];
      case 'telegram':
        return [
          {
            key: `telegram:${linked.telegramUserId}`,
            label: 'Telegram',
            detail: linked.username ? `@${linked.username}` : (linked.firstName ?? 'Telegram'),
            unlink: () => privy.unlinkTelegram(linked.telegramUserId),
          },
        ];
      case 'google_oauth':
        return [
          {
            key: `google:${linked.subject}`,
            label: 'Google',
            detail: linked.email,
            unlink: () => privy.unlinkGoogle(linked.subject),
          },
        ];
      case 'twitter_oauth':
        return [
          {
            key: `twitter:${linked.subject}`,
            label: 'X',
            detail: linked.username ? `@${linked.username}` : 'X',
            unlink: () => privy.unlinkTwitter(linked.subject),
          },
        ];
      case 'discord_oauth':
        return [
          {
            key: `discord:${linked.subject}`,
            label: 'Discord',
            detail: linked.username ?? 'Discord',
            unlink: () => privy.unlinkDiscord(linked.subject),
          },
        ];
      case 'apple_oauth':
        return [
          {
            key: `apple:${linked.subject}`,
            label: 'Apple',
            detail: linked.email ?? 'Apple',
            unlink: () => privy.unlinkApple(linked.subject),
          },
        ];
      default:
        return [
          {
            key: `${linked.type}:${user.linkedAccounts.indexOf(linked)}`,
            label: METHOD[linked.type] ?? 'Account',
            detail: '',
          },
        ];
    }
  });
}

function PrivyBridge({ loginRequest, onState }: BridgeProps) {
  const privy = usePrivy();
  const { ready, authenticated, user, login } = privy;
  const session = useApiSession(privy);
  const evm = useCreateWallet();
  const solana = useCreateSolanaWallet();
  const createWallet = useCallback(
    async (family: 'evm' | 'solana') => {
      // A second wallet of a family is an additional one; Privy refuses it otherwise.
      const wallet =
        family === 'evm'
          ? await evm.createWallet({ createAdditional: true })
          : (await solana.createWallet({ createAdditional: true })).wallet;
      if (!wallet.id) throw new Error('The wallet provider gave no id for the new wallet.');
      return { privyWalletId: wallet.id };
    },
    [evm, solana],
  );
  const { signTransaction: signEvm } = useSignTransaction();
  const { signTransaction: signSolana } = useSignSolanaTransaction();
  const { wallets: evmWallets } = useWallets();
  const { wallets: solanaWallets } = useSolanaWallets();
  const sign = useCallback(
    async (item: ToSign): Promise<Signed> => {
      switch (item.format) {
        case 'evm-tx': {
          // An embedded wallet signs every field the server fixed; nothing here is chosen by the browser.
          const { evmTx: tx } = item;
          const { signature } = await signEvm(
            {
              to: tx.to,
              data: tx.data,
              value: BigInt(tx.value),
              nonce: tx.nonce,
              chainId: tx.chainId,
              type: tx.type,
              gasLimit: BigInt(tx.gas),
              ...(tx.maxFeePerGas === undefined ? {} : { maxFeePerGas: BigInt(tx.maxFeePerGas) }),
              ...(tx.maxPriorityFeePerGas === undefined
                ? {}
                : { maxPriorityFeePerGas: BigInt(tx.maxPriorityFeePerGas) }),
              ...(tx.gasPrice === undefined ? {} : { gasPrice: BigInt(tx.gasPrice) }),
            },
            { address: item.from },
          );
          return { bytes: signature };
        }
        case 'evm-request': {
          // A linked EVM wallet signs and sends itself; the API matches what it sent by its hash (H3).
          const wallet = evmWallets.find((entry) => entry.address.toLowerCase() === item.from.toLowerCase());
          if (!wallet) throw new Error('The wallet of this step is not connected.');
          await wallet.switchChain(item.evmRequest.chainId);
          const provider = await wallet.getEthereumProvider();
          const txHash: unknown = await provider.request({
            method: 'eth_sendTransaction',
            params: [
              {
                from: item.from,
                to: item.evmRequest.to,
                data: item.evmRequest.data,
                value: `0x${BigInt(item.evmRequest.value).toString(16)}`,
              },
            ],
          });
          if (typeof txHash !== 'string') throw new Error('The wallet gave no transaction hash.');
          return { txHash };
        }
        case 'solana-tx': {
          const wallet = solanaWallets.find((entry) => entry.address === item.from);
          if (!wallet) throw new Error('The wallet of this step is not connected.');
          const transaction = Uint8Array.from(atob(item.solanaTx.transaction), (char) => char.charCodeAt(0));
          const { signedTransaction } = await signSolana({ transaction, wallet });
          return { bytes: btoa(String.fromCharCode(...signedTransaction)) };
        }
        case 'evm-typed-data':
          // Fail closed: a Permit2 signature is not signed until its domain check is built here.
          throw new Error('Signing typed data is not supported yet.');
      }
    },
    [signEvm, signSolana, evmWallets, solanaWallets],
  );
  const { signMessage: signEvmMessage } = useSignMessage();
  const { signMessage: signSolanaMessage } = useSignSolanaMessage();
  const signChallenge = useCallback(
    async (address: string, text: string) => {
      // The vendor shows the text in its own prompt before it signs.
      if (address.startsWith('0x')) return (await signEvmMessage({ message: text }, { address })).signature;
      const wallet = solanaWallets.find((entry) => entry.address === address);
      if (!wallet) throw new Error('The wallet to sign with is not connected.');
      const { signature } = await signSolanaMessage({ message: new TextEncoder().encode(text), wallet });
      return base58.encode(signature);
    },
    [signEvmMessage, signSolanaMessage, solanaWallets],
  );
  const { exportWallet: exportEvm } = useExportWallet();
  const { exportWallet: exportSolana } = useExportSolanaWallet();
  const exportKey = useCallback(
    // The key shows in the vendor's own frame, on its own domain: this page never reads it.
    (address: string, family: 'evm' | 'solana') =>
      family === 'evm' ? exportEvm({ address }) : exportSolana({ address }),
    [exportEvm, exportSolana],
  );
  const value = useMemo<AuthState>(() => {
    if (!ready) return { status: 'loading' };
    if (authenticated && !user) return { status: 'loading' };
    if (!authenticated || !user) return { status: 'signed-out', signIn: () => login() };
    if (session.accountId === null) return { status: 'loading' };
    const link: Record<Linkable, () => void> = {
      google: privy.linkGoogle,
      telegram: () => privy.linkTelegram(),
    };
    return {
      status: 'signed-in',
      account: { ...accountOf(user), id: session.accountId },
      ...(session.positionsBinding ? { positionsBinding: session.positionsBinding } : {}),
      methods: methodsOf(user, privy),
      link: (method) => link[method](),
      signOut: session.signOut,
      createWallet,
      sign,
      signChallenge,
      exportKey,
      demo: false,
    };
  }, [ready, authenticated, user, login, session, privy, createWallet, sign, signChallenge, exportKey]);
  useLayoutEffect(() => onState(value), [value, onState]);
  const opened = useRef(0);
  useEffect(() => {
    if (!ready || loginRequest === 0 || opened.current === loginRequest || authenticated) return;
    const frame = requestAnimationFrame(() => {
      opened.current = loginRequest;
      login();
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, authenticated, loginRequest, login]);
  return null;
}

// Read once: the connectors of the Solana wallets the browser has (Phantom, Solflare, Backpack).
const solanaConnectors = toSolanaWalletConnectors();

/** Load the SDK beside the app: opening login never remounts pages, drafts, charts or toasts. */
export const VendorAuth = memo(function VendorAuth(props: BridgeProps) {
  if (!privyAppId) return null;
  return (
    <PrivyProvider
      appId={privyAppId}
      config={{
        // Google, Telegram, or a wallet the browser already has (detected wallets sign in too).
        loginMethods: ['google', 'telegram', 'wallet'],
        appearance: {
          // The panel's colour: the vendor derives its surfaces from it (`theme` takes a hex colour).
          theme: '#0b0c0e',
          accentColor: '#e8161f',
          logo: '/images/logo.webp',
          landingHeader: 'Sign in to Invictus',
          showWalletLoginFirst: false,
          walletChainType: 'ethereum-and-solana',
          // Only the wallets installed in this browser (MetaMask, Phantom, Rabby…), not a directory of every wallet.
          walletList: ['detected_ethereum_wallets', 'detected_solana_wallets'],
        },
        externalWallets: { solana: { connectors: solanaConnectors } },
        embeddedWallets: { ethereum: { createOnLogin: 'off' }, solana: { createOnLogin: 'off' } },
      }}
    >
      <PrivyBridge {...props} />
    </PrivyProvider>
  );
});
