FROM rust:1.96.1-trixie@sha256:1f0dbad1df66647807e6952d1db85d0b2bda7606cb2139d82517e4f009967376 AS tools
FROM node:24.24.0-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches patches
COPY packages/db/package.json packages/db/
COPY packages/typescript-config/package.json packages/typescript-config/
RUN corepack enable && pnpm install --frozen-lockfile --filter @invictus/db --prod
COPY --from=tools /usr/bin/openssl /usr/bin/openssl
COPY --from=tools /usr/lib/*-linux-gnu/libcrypto.so.3 /usr/lib/
COPY --from=tools /usr/lib/*-linux-gnu/libssl.so.3 /usr/lib/
COPY packages/db/src packages/db/src
COPY infra/compose/certify.sh packages/db/bootstrap/logins.mjs packages/db/
WORKDIR /repo/packages/db
USER 65532:65532
CMD ["node","logins.mjs"]
