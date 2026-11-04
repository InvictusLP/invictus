# The API: production dependencies and sources, run by Node's type stripping as `pnpm start` does.
# Built from the repository root: docker build -f apps/api/Dockerfile .
ARG NODE_IMAGE=node:24.21.0-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1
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
