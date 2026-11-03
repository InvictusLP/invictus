// Workspace boundaries, declared dependencies and no cycles.
module.exports = {
  forbidden: [
    // The web's feature barrel cycles are fixed separately; every other rule applies to the web.
    { name: 'no-circular', severity: 'error', from: { pathNot: '^apps/web/' }, to: { circular: true } },
    {
      name: 'app-to-app',
      comment: 'An app never imports another app.',
      severity: 'error',
      from: { path: '^apps/([^/]+)/' },
      to: { path: '^apps/', pathNot: '^apps/$1/' },
    },
    {
      name: 'engine-imports-no-chain-or-protocol-module',
      comment:
        "The indexer's `engine/` knows no chain and no protocol by name: it imports nothing under `chains/` or `protocols/`.",
      severity: 'error',
      from: { path: '^apps/indexer/src/engine/' },
      to: { path: '^apps/indexer/src/(chains|protocols)/' },
    },
    {
      name: 'package-to-app',
      comment: 'A package never imports an app.',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
    {
      name: 'core-imports-nothing',
      comment: '`core` imports nothing from the workspace.',
      severity: 'error',
      from: { path: '^packages/core/' },
      to: { path: '^packages/', pathNot: '^packages/core/' },
    },
    {
      name: 'config-imports-only-contracts',
      comment: '`config` imports only `contracts` (the environment names) from the workspace.',
      severity: 'error',
      from: { path: '^packages/config/' },
      to: { path: '^packages/', pathNot: '^packages/(config|contracts|typescript-config)/' },
    },
    {
      name: 'observability-imports-nothing',
      comment: '`observability` imports nothing from the workspace.',
      severity: 'error',
      from: { path: '^packages/observability/' },
      to: { path: '^packages/', pathNot: '^packages/(observability|typescript-config)/' },
    },
    {
      name: 'web-only-contracts-core-and-ui',
      comment: '`web` imports only `contracts`, `core` and `ui`.',
      severity: 'error',
      from: { path: '^apps/web/' },
      to: { path: '^packages/', pathNot: '^packages/(contracts|core|ui|typescript-config)/' },
    },
    {
      name: 'ui-only-core-and-contracts',
      comment: '`ui` imports only `core` and `contracts`.',
      severity: 'error',
      from: { path: '^packages/ui/' },
      to: { path: '^packages/', pathNot: '^packages/(ui|core|contracts|typescript-config)/' },
    },
    {
      name: 'ui-only-from-web-and-console',
      comment: 'Only `web` and `console` import `ui`.',
      severity: 'error',
      from: { path: '^(apps|packages)/', pathNot: '^(apps/web|apps/console|packages/ui)/' },
      to: { path: '^packages/ui/' },
    },
    {
      name: 'console-no-transactions',
      comment: '`console` never imports `transactions`.',
      severity: 'error',
      from: { path: '^apps/console/' },
      to: { path: '^packages/transactions/' },
    },
    {
      name: 'wallets-only-from-api-and-signer-job',
      comment: 'Only `api` and the worker job that advances operations import `wallets`.',
      severity: 'error',
      from: {
        path: '^(apps|packages)/',
        pathNot: '^(apps/api|apps/worker/src/jobs/operation-advance|packages/wallets)/',
      },
      to: { path: '^packages/wallets/' },
    },
    {
      name: 'signer-only-from-signer-job',
      comment: 'The signing entry of `wallets` is imported only by the worker job that advances operations.',
      severity: 'error',
      from: { path: '^(apps|packages)/', pathNot: '^(apps/worker/src/jobs/operation-advance|packages/wallets)/' },
      to: { path: '^packages/wallets/src/signer' },
    },
    {
      name: 'api-no-queue-client',
      comment: '`api` asks for work through outbox rows, never through the queue client.',
      severity: 'error',
      from: { path: '^apps/api/' },
      to: { path: 'node_modules/bullmq/' },
    },
    {
      name: 'contracts-only-core',
      comment: '`contracts` imports only `core`: the browser and every process share it.',
      severity: 'error',
      from: { path: '^packages/contracts/' },
      to: { path: '^packages/', pathNot: '^packages/(contracts|core|typescript-config)/' },
    },
    {
      name: 'chains-only-core-config-observability',
      comment: '`chains` imports only `core`, `config` and `observability`.',
      severity: 'error',
      from: { path: '^packages/chains/' },
      to: { path: '^packages/', pathNot: '^packages/(chains|core|config|observability|typescript-config)/' },
    },
    {
      name: 'protocols-only-core-and-chains',
      comment: '`protocols` imports only `core` and `chains`.',
      severity: 'error',
      from: { path: '^packages/protocols/' },
      to: { path: '^packages/', pathNot: '^packages/(protocols|core|chains|typescript-config)/' },
    },
    {
      name: 'tests-only-from-tests',
      comment:
        "Test helpers (fakes, fixtures) in a package's `tests/` are imported only by tests. Unit tests sit beside their source; integration tests are in `tests/integration/`.",
      severity: 'error',
      from: { path: '^(apps|packages)/[^/]+/src/', pathNot: '\\.test\\.tsx?$' },
      to: { path: '^packages/[^/]+/tests/' },
    },
    {
      name: 'undeclared-dependency',
      comment: 'A package imports only what its package.json declares.',
      severity: 'error',
      from: {},
      to: { dependencyTypes: ['npm-no-pkg', 'npm-unknown'] },
    },
    {
      name: 'unresolvable',
      comment: 'The web mock client imports `asset.ts`, which `build-worker.mjs` generates and git ignores.',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true, pathNot: '^\\./asset\\.ts$' },
    },
  ],
  options: {
    parser: 'swc',
    doNotFollow: { path: 'node_modules' },
    // The web's `@/` import alias (its tsconfig `paths`): TypeScript 7 has no compiler API for the resolver to read
    // them, so the alias is stated once in a small webpack-style file.
    webpackConfig: { fileName: 'depcruise-alias.cjs' },
    tsPreCompilationDeps: true,
    combinedDependencies: false,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['types', 'import', 'node', 'default'],
      extensions: ['.ts', '.tsx', '.mjs', '.js', '.json'],
    },
  },
};
