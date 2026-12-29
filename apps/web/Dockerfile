# The web: the static export with the script that serves it as the edge must (one shell per dynamic route, each page
# with its own headers). The NEXT_PUBLIC_ values are public and read at build time, so they are build arguments.
# Built from the repository root: docker build -f apps/web/Dockerfile .
ARG NODE_IMAGE=node:24.24.0-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6
FROM ${NODE_IMAGE} AS base
RUN corepack enable
WORKDIR /repo

FROM base AS prune
COPY . .
# Cargo discovery is outside this Node-only stage.
RUN rm -f Cargo.toml \
    && pnpm install --frozen-lockfile --filter . --ignore-scripts
RUN pnpm exec turbo prune @invictus/web --docker

FROM base AS build
COPY --from=prune /repo/out/json/ /repo/out/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY --from=prune /repo/out/full/ ./
ARG NEXT_PUBLIC_MOCK_MODE=false
ARG NEXT_PUBLIC_POSITIONS_BOUND_SESSION=false
ARG NEXT_PUBLIC_API_ORIGIN
# Required: a build without mock data stops without the https origin of the site.
ARG NEXT_PUBLIC_SITE_ORIGIN
ARG NEXT_PUBLIC_LOGO_ORIGIN
ARG NEXT_PUBLIC_PRIVY_APP_ID
ARG NEXT_PUBLIC_TELEGRAM_BOT
ARG NEXT_PUBLIC_NOINDEX
# A release build (RELEASE_BUILD=true) needs the security contact and expiry.
ARG RELEASE_BUILD=false
ARG SECURITY_CONTACT
ARG SECURITY_EXPIRES
RUN pnpm --filter @invictus/web build

# No dependencies: the server and the modules it imports.
# The runtime needs only Node: npm, corepack and yarn (with their own dependencies, which the scan would report) go.
FROM ${NODE_IMAGE} AS runtime
# Links the GitHub Container Registry package to this repository and describes it there.
LABEL org.opencontainers.image.source="https://github.com/InvictusLP/invictus" \
      org.opencontainers.image.description="INVICTUS web: the terminal's static shells" \
      org.opencontainers.image.licenses="LicenseRef-Proprietary"
# Upgrade the pinned Debian security fix before shipping the runtime.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libzstd1=1.5.7+dfsg-1+deb13u1 \
    && rm -rf /var/lib/apt/lists/* \
    && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /repo/apps/web/out out
COPY --from=build /repo/apps/web/scripts/preview.mjs /repo/apps/web/scripts/shells.mjs /repo/apps/web/scripts/encoding.mjs scripts/
COPY --from=build /repo/apps/web/src/lib/origins.mjs src/lib/
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s CMD ["node", "-e", "fetch(process.argv[1]).then(res => process.exit(res.ok ? 0 : 1), () => process.exit(1))", "http://127.0.0.1:3000/"]
CMD ["node", "scripts/preview.mjs"]
