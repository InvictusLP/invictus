// How a chain and a protocol are named and drawn. Display only: which chains and protocols exist, and what a pool
// belongs to, comes from the API. A logo that is not in `public/` is null, and the caller draws the first letter.

// The coin that pays gas on each chain, checked on 2026-10-24 (Alchemy and BitGo for Robinhood Chain, docs.arc.io and
// Bitquery for Arc). `mark` when the chain is drawn with this coin's own picture (ETH on Ethereum), so the two are not
// shown twice. `same` lists the token contracts that are the native balance itself, never a second one: Arc's USDC
// ERC-20 at 0x3600…0000 reads the same USDC that pays its gas, so the two are never added up.
const ETH = { symbol: 'ETH', name: 'Ether', logo: '/images/tokens/eth.webp' } as const;

export const CHAINS = [
  {
    id: 'solana',
    caip2: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
    name: 'Solana',
    logo: '/images/chains/solana.webp',
    gas: { symbol: 'SOL', name: 'Solana', logo: '/images/tokens/sol.webp', mark: true, same: [] },
  },
  {
    id: 'ethereum',
    caip2: 'eip155:1',
    name: 'Ethereum',
    logo: '/images/chains/ethereum.webp',
    gas: { ...ETH, mark: true, same: [] },
  },
  {
    id: 'base',
    caip2: 'eip155:8453',
    name: 'Base',
    logo: '/images/chains/base.webp',
    gas: { ...ETH, mark: false, same: [] },
  },
  {
    id: 'robinhood',
    caip2: 'eip155:4663',
    name: 'Robinhood',
    logo: '/images/chains/robinhood.webp',
    gas: { ...ETH, mark: false, same: [] },
  },
  {
    id: 'bsc',
    caip2: 'eip155:56',
    name: 'BSC',
    logo: '/images/chains/bsc.webp',
    gas: { symbol: 'BNB', name: 'BNB', logo: '/images/tokens/bnb.webp', mark: true, same: [] },
  },
  {
    id: 'arc',
    caip2: 'eip155:5042',
    name: 'Arc',
    logo: '/images/chains/arc.webp',
    gas: {
      symbol: 'USDC',
      name: 'USD Coin',
      logo: '/images/tokens/usdc.webp',
      mark: false,
      same: ['0x3600000000000000000000000000000000000000'],
    },
  },
  {
    id: 'hyperevm',
    caip2: 'eip155:999',
    name: 'HyperEVM',
    logo: '/images/chains/hyperliquid.webp',
    gas: { symbol: 'HYPE', name: 'Hyperliquid', logo: '/images/tokens/hype.webp', mark: true, same: [] },
  },
] as const;

// Keyed by the protocol name of a pool identity.
const PROTOCOLS: Record<string, { name: string; logo: string | null }> = {
  uniswap: { name: 'Uniswap', logo: '/images/protocols/uniswap.webp' },
  pancake: { name: 'PancakeSwap', logo: '/images/protocols/pancakeswap.webp' },
  aerodrome: { name: 'Aerodrome', logo: '/images/protocols/aerodrome.webp' },
  ramses: { name: 'Ramses', logo: '/images/protocols/ramses.webp' },
  meteora: { name: 'Meteora', logo: '/images/protocols/meteora.webp' },
  raydium: { name: 'Raydium', logo: '/images/protocols/raydium.webp' },
};

/** The chain with this CAIP-2 id, or undefined when this app has no name and logo for it. */
export const chainOf = (caip2: string) => CHAINS.find((chain) => chain.caip2 === caip2);
export const protocolOf = (protocol: string) => PROTOCOLS[protocol];

// Launchpads whose logo is in `public/`, by the id the API sends. Another one is drawn as its first letter.
const LAUNCHPAD_LOGOS: Record<string, string> = {
  akafun: '/images/launchpads/akafun.webp',
  bags: '/images/launchpads/bags.webp',
  bankr: '/images/launchpads/bankr.webp',
  believe: '/images/launchpads/believe.webp',
  bonkfun: '/images/launchpads/bonkfun.webp',
  boop: '/images/launchpads/boop.webp',
  clanker: '/images/launchpads/clanker.webp',
  clanktrade: '/images/launchpads/clanktrade.webp',
  daosfun: '/images/launchpads/daosfun.webp',
  flap: '/images/launchpads/flap.webp',
  flaunch: '/images/launchpads/flaunch.webp',
  fourmeme: '/images/launchpads/fourmeme.webp',
  hypermeme: '/images/launchpads/hypermeme.webp',
  jupstudio: '/images/launchpads/jupstudio.webp',
  launchlab: '/images/launchpads/launchlab.webp',
  liquidlaunch: '/images/launchpads/liquidlaunch.webp',
  long: '/images/launchpads/long.webp',
  meteoradbc: '/images/launchpads/meteoradbc.webp',
  minara: '/images/launchpads/minara.webp',
  mintclub: '/images/launchpads/mintclub.webp',
  moonshot: '/images/launchpads/moonshot.webp',
  o1: '/images/launchpads/o1.webp',
  pair: '/images/launchpads/pair.webp',
  pons: '/images/launchpads/pons.webp',
  poolsfun: '/images/launchpads/poolsfun.webp',
  poolstrade: '/images/launchpads/poolstrade.webp',
  printr: '/images/launchpads/printr.webp',
  pumpfun: '/images/launchpads/pumpfun.webp',
  signal: '/images/launchpads/signal.webp',
  virtuals: '/images/launchpads/virtuals.webp',
  zora: '/images/launchpads/zora.webp',
};
export const launchpadLogo = (id: string) => LAUNCHPAD_LOGOS[id] ?? null;

// A version is written as the protocol itself names it. PancakeSwap Infinity has two pool types, and they are known by
// the type alone: concentrated liquidity (CLAMM) and liquidity bins (LBAMM).
const VERSION_LABELS: Record<string, string> = { 'infinity-cl': 'CLAMM', 'infinity-bin': 'LBAMM' };
export const versionLabel = (variant: string) => VERSION_LABELS[variant] ?? variant.replaceAll('-', ' ').toUpperCase();

// The block explorers of each chain, by the chain's id, the first the default. The list is the owner's (2026-10-13),
// corrected on 2026-10-24 after each page was opened with a real address, token and hash of its chain
// (`invictus-research/2026-10-url-patterns`): RobinScan and ArcScan are Etherscan's (`robin.etherscan.io`,
// `arc.etherscan.io`; `robinscan.io`, `arcscan.io` and `arcscan.app` do not resolve), Orb moved to `orbmarkets.io`, and
// HypurrScan was dropped: it is HyperCore's explorer and fails on a HyperEVM transaction. No third HyperEVM explorer
// answered one, so HyperEVM has two.
// Each explorer has the page of a wallet, of a contract (its code, for a pool or a hook), of a token, and of a
// transaction (a hash, or a signature on Solana). An explorer with no page of a kind opens its address page instead.
type Explorer = {
  id: string;
  name: string;
  address: (address: string) => string;
  contract: (address: string) => string;
  token: (address: string) => string;
  tx: (hash: string) => string;
};
// Explorers built on Etherscan's or Blockscout's software share their paths; only the code tab differs.
const etherscanLike = (id: string, name: string, origin: string): Explorer => ({
  id,
  name,
  address: (address) => `${origin}/address/${address}`,
  contract: (address) => `${origin}/address/${address}#code`,
  token: (address) => `${origin}/token/${address}`,
  tx: (hash) => `${origin}/tx/${hash}`,
});
const blockscout = (origin: string, name = 'Blockscout'): Explorer => ({
  ...etherscanLike('blockscout', name, origin),
  contract: (address) => `${origin}/address/${address}?tab=contract`,
});
const EXPLORERS: Record<string, readonly Explorer[]> = {
  solana: [
    {
      id: 'solscan',
      name: 'Solscan',
      address: (address) => `https://solscan.io/account/${address}`,
      contract: (address) => `https://solscan.io/account/${address}`,
      token: (address) => `https://solscan.io/token/${address}`,
      tx: (hash) => `https://solscan.io/tx/${hash}`,
    },
    {
      id: 'orb',
      name: 'Orb',
      address: (address) => `https://orbmarkets.io/address/${address}/history`,
      contract: (address) => `https://orbmarkets.io/address/${address}/history`,
      token: (address) => `https://orbmarkets.io/token/${address}`,
      tx: (hash) => `https://orbmarkets.io/tx/${hash}`,
    },
    // One page for every account, a token's included.
    {
      id: 'solana',
      name: 'Solana Explorer',
      address: (address) => `https://explorer.solana.com/address/${address}`,
      contract: (address) => `https://explorer.solana.com/address/${address}`,
      token: (address) => `https://explorer.solana.com/address/${address}`,
      tx: (hash) => `https://explorer.solana.com/tx/${hash}`,
    },
  ],
  ethereum: [
    etherscanLike('etherscan', 'Etherscan', 'https://etherscan.io'),
    blockscout('https://eth.blockscout.com'),
    // One page for every address, a token's included.
    {
      id: 'ethplorer',
      name: 'Ethplorer',
      address: (address) => `https://ethplorer.io/address/${address}`,
      contract: (address) => `https://ethplorer.io/address/${address}`,
      token: (address) => `https://ethplorer.io/address/${address}`,
      tx: (hash) => `https://ethplorer.io/tx/${hash}`,
    },
  ],
  base: [
    etherscanLike('basescan', 'BaseScan', 'https://basescan.org'),
    blockscout('https://base.blockscout.com'),
    // Routescan serves every chain from one host, so each page names Base; its token page cannot, and opens Ethereum's.
    {
      id: 'routescan',
      name: 'Routescan',
      address: (address) => `https://routescan.io/address/${address}?chainid=8453`,
      contract: (address) => `https://routescan.io/address/${address}/contract/8453/code`,
      token: (address) => `https://routescan.io/address/${address}?chainid=8453`,
      tx: (hash) => `https://routescan.io/tx/${hash}?chainid=8453`,
    },
  ],
  robinhood: [
    etherscanLike('rh-scan', 'RH-Scan', 'https://rh-scan.com'),
    etherscanLike('robinscan', 'RobinScan', 'https://robin.etherscan.io'),
    blockscout('https://robinhoodchain.blockscout.com'),
  ],
  bsc: [
    etherscanLike('bscscan', 'BscScan', 'https://bscscan.com'),
    etherscanLike('bsctrace', 'BSCTrace', 'https://bsctrace.com'),
    // OKX's explorer under its own name, OKLink: `okx.com` is blocked by some providers and did not answer.
    {
      id: 'okx',
      name: 'OKX Explorer',
      address: (address) => `https://www.oklink.com/bsc/address/${address}`,
      contract: (address) => `https://www.oklink.com/bsc/address/${address}/contract`,
      token: (address) => `https://www.oklink.com/bsc/token/${address}`,
      tx: (hash) => `https://www.oklink.com/bsc/tx/${hash}`,
    },
  ],
  arc: [
    { ...blockscout('https://explorer.arc.io', 'Arc Explorer'), id: 'arc' },
    etherscanLike('arcscan', 'ArcScan', 'https://arc.etherscan.io'),
  ],
  hyperevm: [
    etherscanLike('hyperevmscan', 'HyperEVMScan', 'https://hyperevmscan.io'),
    // Its token page did not show the token, so a token opens on its address page.
    {
      id: 'hyperscan',
      name: 'Hyperscan',
      address: (address) => `https://www.hyperscan.com/address/${address}`,
      contract: (address) => `https://www.hyperscan.com/address/${address}`,
      token: (address) => `https://www.hyperscan.com/address/${address}`,
      tx: (hash) => `https://www.hyperscan.com/tx/${hash}`,
    },
  ],
};
export const explorersOf = (chainId: string) => EXPLORERS[chainId] ?? [];
/** The explorer a user chose for a chain, or the chain's default; undefined when the chain has none listed. */
export const explorerOf = (chainId: string, chosen: string | undefined) => {
  const explorers = explorersOf(chainId);
  return explorers.find((explorer) => explorer.id === chosen) ?? explorers[0];
};

// Where a pool is shown on its protocol's own site, each pattern opened with a real pool on 2026-10-24
// (`invictus-research/2026-10-url-patterns`). A protocol, chain or version with no page for one pool gets the
// protocol's site: Aerodrome's pools are found by their two tokens, which this link does not have. PancakeSwap's
// Infinity pools and its chains other than BSC follow the same route, unopened (INFERRED).
const UNISWAP_CHAINS: Record<string, string> = {
  ethereum: 'ethereum',
  base: 'base',
  robinhood: 'robinhood',
  bsc: 'bnb',
  arc: 'arc',
};
const PANCAKE_CHAINS: Record<string, string> = { bsc: 'bsc', ethereum: 'eth', base: 'base' };
/** The EVM chain id of a chain, from its CAIP-2 id. */
const evmChainId = (chainId: string | undefined) =>
  CHAINS.find((chain) => chain.id === chainId)?.caip2.match(/^eip155:(\d+)$/)?.[1];
const PROTOCOL_SITES: Record<string, (chainId: string | undefined, variant: string, key: string) => string> = {
  uniswap: (chainId, _variant, key) => {
    const chain = chainId ? UNISWAP_CHAINS[chainId] : undefined;
    return chain ? `https://app.uniswap.org/explore/pools/${chain}/${key.toLowerCase()}` : 'https://app.uniswap.org/';
  },
  pancake: (chainId, _variant, key) => {
    const chain = chainId ? PANCAKE_CHAINS[chainId] : undefined;
    return chain ? `https://pancakeswap.finance/liquidity/pool/${chain}/${key}` : 'https://pancakeswap.finance/';
  },
  // Ramses left `app.ramses.exchange`; its pools carry their chain's id.
  ramses: (chainId, _variant, key) => {
    const id = evmChainId(chainId);
    return id
      ? `https://www.ramses.xyz/liquidity/${key.toLowerCase()}?chainId=${id}`
      : 'https://www.ramses.xyz/liquidity';
  },
  aerodrome: () => 'https://aerodrome.finance/pools',
  meteora: (_chainId, variant, key) =>
    variant === 'dlmm'
      ? `https://app.meteora.ag/dlmm/${key}`
      : variant === 'damm-v2'
        ? `https://app.meteora.ag/dammv2/${key}`
        : 'https://app.meteora.ag/',
  // A concentrated pool opens on its position page, the others on their deposit page: Raydium has no page that only
  // shows a pool.
  raydium: (_chainId, variant, key) =>
    variant === 'clmm'
      ? `https://raydium.io/clmm/create-position/?pool_id=${key}`
      : `https://raydium.io/liquidity/increase/?mode=add&pool_id=${key}`,
};
/** The page of a pool on its protocol's site, or undefined for a protocol this app has no site for. */
export const protocolPoolUrl = (protocol: string, chainId: string | undefined, variant: string, key: string) =>
  PROTOCOL_SITES[protocol]?.(chainId, variant, key);

// The launchpads, by the id the API sends, each with its site and, where it has one, the page of a token it launched,
// on the chains that page serves. The pages are in `invictus-research/2026-10-url-patterns` with the source of each:
// most were read in the launchpad's own site; some come only from a third party's registry and were not opened. Mint
// Club and Hoodit have no page by token address, and Moonshot none of its own.
// A site's own name of a chain, where it serves it.
const on = (slugs: Record<string, string>, chainId: string) => slugs[chainId];
type Launchpad = { site: string; token?: (chainId: string, address: string) => string | undefined };
const LAUNCHPADS: Record<string, Launchpad> = {
  // Solana
  pumpfun: { site: 'https://pump.fun', token: (_chain, address) => `https://pump.fun/coin/${address}` },
  bonkfun: { site: 'https://bonk.fun', token: (_chain, address) => `https://bonk.fun/token/${address}` },
  bags: { site: 'https://bags.fm', token: (_chain, address) => `https://bags.fm/${address}` },
  boop: { site: 'https://boop.fun', token: (_chain, address) => `https://boop.fun/tokens/${address}` },
  believe: { site: 'https://believe.app', token: (_chain, address) => `https://believe.app/coin/${address}` },
  heaven: { site: 'https://heaven.xyz', token: (_chain, address) => `https://heaven.xyz/token/${address}` },
  launchlab: {
    site: 'https://raydium.io/launchpad/',
    token: (_chain, address) => `https://raydium.io/launchpad/token?mint=${address}`,
  },
  jupstudio: { site: 'https://studio.jup.ag', token: (_chain, address) => `https://studio.jup.ag/tokens/${address}` },
  meteoradbc: {
    site: 'https://app.meteora.ag',
    token: (_chain, address) => `https://app.meteora.ag/tokens/${address}`,
  },
  stonkfun: {
    site: 'https://www.stonkfun.xyz',
    token: (_chain, address) => `https://www.stonkfun.xyz/token/${address}`,
  },
  daosfun: { site: 'https://daos.fun', token: (_chain, address) => `https://daos.fun/dao/${address}` },
  moonshot: { site: 'https://moonshot.com' },
  printr: {
    site: 'https://app.printr.money',
    token: (_chain, address) => `https://app.printr.money/v2/trade/${address}`,
  },
  // BSC, Base and Ethereum
  fourmeme: { site: 'https://four.meme', token: (_chain, address) => `https://four.meme/token/${address}` },
  flap: {
    site: 'https://flap.sh',
    token: (chain, address) => {
      const slug = on({ bsc: 'bnb', base: 'base', robinhood: 'robinhood' }, chain);
      return slug ? `https://flap.sh/${slug}/${address}` : undefined;
    },
  },
  clanker: { site: 'https://clanker.world', token: (_chain, address) => `https://clanker.world/clanker/${address}` },
  zora: {
    site: 'https://zora.co',
    token: (chain, address) => (chain === 'base' ? `https://zora.co/coin/base:${address}` : undefined),
  },
  flaunch: {
    site: 'https://flaunch.gg',
    token: (chain, address) => {
      const slug = on({ base: 'base', robinhood: 'robinhood' }, chain);
      return slug ? `https://flaunch.gg/${slug}/coins/${address}` : undefined;
    },
  },
  bankr: { site: 'https://bankr.bot', token: (_chain, address) => `https://bankr.bot/launches/${address}` },
  virtuals: {
    site: 'https://app.virtuals.io',
    token: (_chain, address) => `https://app.virtuals.io/prototypes/${address}`,
  },
  apestore: {
    site: 'https://ape.store',
    token: (chain, address) => {
      const slug = on({ base: 'base', robinhood: 'robinhood' }, chain);
      return slug ? `https://ape.store/${slug}/${address}` : undefined;
    },
  },
  long: { site: 'https://app.long.xyz', token: (_chain, address) => `https://app.long.xyz/tokens/${address}` },
  o1: {
    site: 'https://launch.o1.exchange',
    // Base is the site's own chain and needs no parameter.
    token: (chain, address) => {
      const id = chain === 'base' ? '' : on({ robinhood: '4663', arc: '5042', bsc: '56' }, chain);
      return id === undefined ? undefined : `https://launch.o1.exchange/token/${address}${id ? `?chain=${id}` : ''}`;
    },
  },
  mintclub: { site: 'https://mint.club' },
  // Robinhood
  pons: { site: 'https://ponsfamily.com', token: (_chain, address) => `https://ponsfamily.com/launchpad/${address}` },
  poolsfun: { site: 'https://pools.fun', token: (_chain, address) => `https://pools.fun/token/${address}` },
  poolstrade: { site: 'https://pools.trade', token: (_chain, address) => `https://pools.trade/t/${address}` },
  pair: { site: 'https://pair.fund', token: (_chain, address) => `https://pair.fund/tokens/${address}` },
  clanktrade: { site: 'https://clank.trade', token: (_chain, address) => `https://clank.trade/coin/${address}` },
  frontier: { site: 'https://frontier.fun', token: (_chain, address) => `https://frontier.fun/coin/${address}` },
  hoodit: { site: 'https://hoodit.xyz' },
  // Arc
  akafun: { site: 'https://aka.fun', token: (_chain, address) => `https://aka.fun/token/${address}` },
  minara: { site: 'https://minara.fun', token: (_chain, address) => `https://minara.fun/token/${address}` },
  // HyperEVM
  liquidlaunch: {
    site: 'https://liquidlaunch.app',
    token: (_chain, address) => `https://liquidlaunch.app/token/${address}`,
  },
  hypermeme: { site: 'https://www.hyper.meme', token: (_chain, address) => `https://www.hyper.meme/coin/${address}` },
  signal: { site: 'https://signal.family', token: (_chain, address) => `https://signal.family/t/${address}` },
};
/**
 * The page of a token on the launchpad it came from, or the launchpad's site when it has no page for the token on this
 * chain or the token is the chain's own coin; undefined for a launchpad this app does not know.
 */
export const launchpadUrl = (id: string, chainId: string | undefined, token: string | null) => {
  const launchpad = LAUNCHPADS[id];
  if (!launchpad) return undefined;
  return (chainId && token ? launchpad.token?.(chainId, token) : undefined) ?? launchpad.site;
};

// The trading terminals a pool or its token can be opened in (owner, 2026-10-23: the quick links of the pool's
// Overview), each on the chains it serves, by its own name of the chain. A link needs the pool's address, or the base
// token's; a native coin has no token page.
type QuickSite = {
  id: string;
  name: string;
  logo: string;
  url: (chainId: string, pool: string, token: string | null) => string | undefined;
};
// The trading terminals first, then the screeners (owner, 2026-10-23); BasedBot in Birdeye's place, after Axiom (owner,
// 2026-10-24). Each chain name was opened with a real pool or token on 2026-10-24 (`invictus-research/2026-10-url-patterns`);
// DexScreener did not find an Arc pool.
const QUICK_SITES: readonly QuickSite[] = [
  {
    id: 'gmgn',
    name: 'GMGN',
    logo: '/images/links/gmgn.webp',
    url: (chainId, _pool, token) => {
      const slug = on(
        {
          solana: 'sol',
          ethereum: 'eth',
          base: 'base',
          bsc: 'bsc',
          robinhood: 'robinhood',
          arc: 'arc',
          hyperevm: 'hyperevm',
        },
        chainId,
      );
      return slug && token ? `https://gmgn.ai/${slug}/token/${token}` : undefined;
    },
  },
  {
    id: 'axiom',
    name: 'Axiom',
    logo: '/images/links/axiom.webp',
    // The page of the token (owner, 2026-10-23: `axiom.trade/token/<address>?chain=eth`; 2026-10-24: the chain names).
    url: (chainId, _pool, token) => {
      const slug = on(
        {
          solana: 'sol',
          ethereum: 'eth',
          base: 'base',
          bsc: 'bnb',
          robinhood: 'robinhood',
          arc: 'arc',
          hyperevm: 'hype',
        },
        chainId,
      );
      return slug && token ? `https://axiom.trade/token/${token}?chain=${slug}` : undefined;
    },
  },
  {
    id: 'basedbot',
    name: 'BasedBot',
    logo: '/images/links/basedbot.webp',
    url: (chainId, _pool, token) => {
      const slug = on(
        {
          solana: 'solana',
          ethereum: 'eth',
          base: 'base',
          bsc: 'bsc',
          robinhood: 'robinhood',
          arc: 'arc',
          hyperevm: 'hype',
        },
        chainId,
      );
      return slug && token ? `https://basedbot.app/token/${slug}/${token}` : undefined;
    },
  },
  {
    id: 'dexscreener',
    name: 'DexScreener',
    logo: '/images/links/dexscreener.webp',
    url: (chainId, pool) => {
      const slug = on(
        {
          solana: 'solana',
          ethereum: 'ethereum',
          base: 'base',
          bsc: 'bsc',
          robinhood: 'robinhood',
          hyperevm: 'hyperevm',
        },
        chainId,
      );
      return slug ? `https://dexscreener.com/${slug}/${pool}` : undefined;
    },
  },
  {
    id: 'geckoterminal',
    name: 'GeckoTerminal',
    logo: '/images/links/geckoterminal.webp',
    url: (chainId, pool) => {
      const slug = on(
        {
          solana: 'solana',
          ethereum: 'eth',
          base: 'base',
          bsc: 'bsc',
          robinhood: 'robinhood',
          arc: 'arc',
          hyperevm: 'hyperevm',
        },
        chainId,
      );
      return slug ? `https://www.geckoterminal.com/${slug}/pools/${pool}` : undefined;
    },
  },
  {
    id: 'dextools',
    name: 'DEXTools',
    logo: '/images/links/dextools.webp',
    url: (chainId, pool) => {
      const slug = on(
        {
          solana: 'solana',
          ethereum: 'ether',
          base: 'base',
          bsc: 'bnb',
          robinhood: 'robinhood',
          arc: 'arc',
          hyperevm: 'hyperevm',
        },
        chainId,
      );
      return slug ? `https://www.dextools.io/app/en/${slug}/pair-explorer/${pool}` : undefined;
    },
  },
];
/**
 * The quick links of a pool, every site in the same order on every pool (owner, 2026-10-23): the page of the pool or
 * of its base token, or no `href` where the site does not serve the chain or the base is the chain's own coin.
 */
export const quickLinksOf = (chainId: string | undefined, pool: string, token: string | null) =>
  QUICK_SITES.map((site) => ({
    id: site.id,
    name: site.name,
    logo: site.logo,
    href: chainId ? site.url(chainId, pool, token) : undefined,
  }));

// The swap sources Invictus compares (`SWAP_SOURCES`), each by its own name and logo (owner, 2026-10-23: real logos).
const SWAP_SOURCE_INFO: Record<string, { name: string; logo: string }> = {
  jupiter: { name: 'Jupiter', logo: '/images/providers/jupiter.webp' },
  kyberswap: { name: 'KyberSwap', logo: '/images/providers/kyberswap.webp' },
  uniswap: { name: 'Uniswap', logo: '/images/protocols/uniswap.webp' },
  '0x': { name: '0x', logo: '/images/providers/0x.webp' },
  lifi: { name: 'LI.FI', logo: '/images/providers/lifi.webp' },
  velora: { name: 'Velora', logo: '/images/providers/velora.webp' },
  relay: { name: 'Relay', logo: '/images/providers/relay.webp' },
};
/** A swap source's name and logo; its id as its name when this app has none. */
export const swapSourceOf = (id: string) => SWAP_SOURCE_INFO[id] ?? { name: id, logo: null };
