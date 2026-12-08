# The Telegram bot: production dependencies and sources, run by Node's type stripping. It serves the webhook on 8082.
# Built from the repository root: docker build -f apps/telegram/Dockerfile .
ARG NODE_IMAGE=node:24.22.3-trixie-slim@sha256:4d00acb4bcc42c454c4eb801526f7ad7f772ea3bd4fd168c5cc2e384abcbb9d4
FROM ${NODE_IMAGE} AS base
RUN corepack enable
WORKDIR /repo

# `turbo prune` keeps this app and the packages it imports, with a lockfile for just those.
FROM base AS prune
COPY . .
# Cargo discovery is outside this Node-only stage.
RUN rm -f Cargo.toml \
    && pnpm install --frozen-lockfile --filter . --ignore-scripts
RUN pnpm exec turbo prune @invictus/telegram --docker

# The manifests alone, so this layer is rebuilt only when dependencies change.
FROM base AS deps
COPY --from=prune /repo/out/json/ /repo/out/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod --ignore-scripts

# The runtime needs only Node: npm, corepack and yarn (with their own dependencies, which the scan would report) go.
FROM ${NODE_IMAGE} AS runtime
# Links the GitHub Container Registry package to this repository and describes it there.
LABEL org.opencontainers.image.source="https://github.com/InvictusLP/invictus" \
      org.opencontainers.image.description="INVICTUS telegram: the bot webhook that links a chat to an account" \
      org.opencontainers.image.licenses="LicenseRef-Proprietary"
# Upgrade the pinned Debian security fix before shipping the runtime.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libzstd1=1.5.7+dfsg-1+deb13u1 \
    && rm -rf /var/lib/apt/lists/* \
    && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-*
ENV NODE_ENV=production
WORKDIR /app/apps/telegram
COPY --from=deps /repo/ /app/
COPY --from=prune /repo/out/full/ /app/
COPY tooling/scripts/secrets-env.sh /usr/local/bin/secrets-env
USER node
ENTRYPOINT ["secrets-env"]
EXPOSE 8082
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s CMD ["node", "-e", "fetch(process.argv[1]).then(res => process.exit(res.ok ? 0 : 1), () => process.exit(1))", "http://127.0.0.1:8082/livez"]
CMD ["node", "./src/main.ts"]
