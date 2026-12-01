// Workspace boundaries, declared dependencies and no cycles.
module.exports = {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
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
      name: 'config-imports-only-schemas',
      comment: '`config` imports only `schemas` (the environment names) from the workspace.',
      severity: 'error',
      from: { path: '^packages/config/' },
      to: { path: '^packages/', pathNot: '^packages/(config|schemas|typescript-config)/' },
    },
    {
      name: 'observability-imports-nothing',
      comment: '`observability` imports nothing from the workspace.',
      severity: 'error',
      from: { path: '^packages/observability/' },
      to: { path: '^packages/', pathNot: '^packages/(observability|typescript-config)/' },
    },
    {
      name: 'web-only-schemas-core-and-ui',
      comment: '`web` imports only `schemas`, `core` and `ui`.',
      severity: 'error',
      from: { path: '^apps/web/' },
      to: { path: '^packages/', pathNot: '^packages/(schemas|core|ui|typescript-config)/' },
    },
    {
      name: 'ui-only-core-and-schemas',
      comment: '`ui` imports only `core` and `schemas`.',
      severity: 'error',
      from: { path: '^packages/ui/' },
      to: { path: '^packages/', pathNot: '^packages/(ui|core|schemas|typescript-config)/' },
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
      name: 'private-procedures-through-ctx-db',
      comment:
        'A private procedure reaches the database only through `call.db`, which scopes the transaction to the caller: it imports neither `pg` nor the services.',
      severity: 'error',
      from: { path: '^apps/api/src/procedures/(account|wallets)/' },
      to: { path: ['node_modules/pg/', '^apps/api/src/services\\.ts$'] },
    },
    {
      name: 'api-no-queue-client',
      comment: '`api` asks for work through outbox rows, never through the queue client.',
      severity: 'error',
      from: { path: '^apps/api/' },
      to: { path: 'node_modules/bullmq/' },
    },
    {
      name: 'schemas-only-core',
      comment: '`schemas` imports only `core`: the browser and every process share it.',
      severity: 'error',
      from: { path: '^packages/schemas/' },
      to: { path: '^packages/', pathNot: '^packages/(schemas|core|typescript-config)/' },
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
      name: 'providers-only-core-schemas-config-observability',
      comment: '`providers` imports only `core`, `schemas`, `config` and `observability`.',
      severity: 'error',
      from: { path: '^packages/providers/' },
      to: {
        path: '^packages/',
        pathNot: '^packages/(providers|core|schemas|config|observability|typescript-config)/',
      },
    },
    {
      name: 'data-only-core-schemas-protocols',
      comment: '`data` imports only `core`, `schemas` and `protocols`.',
      severity: 'error',
      from: { path: '^packages/data/' },
      to: { path: '^packages/', pathNot: '^packages/(data|core|schemas|protocols|typescript-config)/' },
    },
    {
      name: 'data-pure-core',
      comment: 'The source of `data` does no I/O and reads no process state: it imports no Node module and only `zod`.',
      severity: 'error',
      from: { path: '^packages/data/src/', pathNot: '\\.test\\.ts$' },
      to: {
        dependencyTypes: ['core', 'npm', 'npm-dev', 'npm-optional', 'npm-peer', 'npm-bundled'],
        pathNot: '/node_modules/zod/',
      },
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
      from: { pathNot: '^apps/web/cloudflare/entry\\.mjs$' },
      to: { couldNotResolve: true, pathNot: '^\\./asset\\.ts$' },
    },
    {
      name: 'unresolvable-preview-entry',
      comment: 'The Cloudflare deployment bundles the shell manifest generated by the web build.',
      severity: 'error',
      from: { path: '^apps/web/cloudflare/entry\\.mjs$' },
      to: { couldNotResolve: true, pathNot: '^\\.\\./out/_shells\\.json$' },
    },
  ],
  options: {
    parser: 'swc',
    doNotFollow: { path: 'node_modules' },
    // Build output is not source: the web's static export is cruised only if it is excluded here.
    exclude: { path: '/\\.next/|^apps/web/out/' },
    // The web's `@/` import alias (its tsconfig `paths`): TypeScript 7 has no compiler API for the resolver to read
    // them, so the alias is stated once in a small webpack-style file.
    webpackConfig: { fileName: 'tooling/depcruise-alias.cjs' },
    // Off: the TypeScript compiler it needs is not compatible with the pinned typescript 7.0, so the extraction never
    // ran; swc (above) reads the same import edges, type-only and dynamic imports included.
    tsPreCompilationDeps: false,
    combinedDependencies: false,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['types', 'import', 'node', 'default'],
      extensions: ['.ts', '.tsx', '.mjs', '.js', '.json'],
    },
  },
};
