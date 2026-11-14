# The API: production dependencies and sources, run by Node's type stripping as `pnpm start` does.
# Built from the repository root: docker build -f apps/api/Dockerfile .
ARG NODE_IMAGE=node:24.22.2-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8
FROM ${NODE_IMAGE} AS base
RUN corepack enable
WORKDIR /repo

# `turbo prune` keeps this app and the packages it imports, with a lockfile for just those.
FROM base AS prune
COPY . .
RUN pnpm install --frozen-lockfile --filter . --ignore-scripts && pnpm exec turbo prune @invictus/api --docker

# The manifests alone, so this layer is rebuilt only when dependencies change.
FROM base AS deps
COPY --from=prune /repo/out/json/ /repo/out/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod --ignore-scripts

# The runtime needs only Node: npm, corepack and yarn (with their own dependencies, which the scan would report) go.
FROM ${NODE_IMAGE} AS runtime
# Links the GitHub Container Registry package to this repository and describes it there.
LABEL org.opencontainers.image.source="https://github.com/InvictusLP/invictus-app" \
      org.opencontainers.image.description="INVICTUS api: the contract over HTTP and the live WebSocket" \
      org.opencontainers.image.licenses="LicenseRef-Proprietary"
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-*
ENV NODE_ENV=production
WORKDIR /app/apps/api
COPY --from=deps /repo/ /app/
COPY --from=prune /repo/out/full/ /app/
COPY tooling/scripts/secrets-env.sh /usr/local/bin/secrets-env
USER node
ENTRYPOINT ["secrets-env"]
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/livez"]
CMD ["node", "--import", "./src/telemetry.ts", "./src/main.ts"]
