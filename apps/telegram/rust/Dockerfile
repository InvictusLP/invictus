# docker build -f apps/telegram/rust/Dockerfile .
FROM rust:1.96.1-trixie@sha256:1f0dbad1df66647807e6952d1db85d0b2bda7606cb2139d82517e4f009967376 AS build
WORKDIR /repo
COPY Cargo.toml Cargo.lock ./
COPY apps apps
COPY packages packages
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/repo/target \
    cargo build -j 2 --locked --release -p invictus-telegram --bin invictus-telegram \
    && cp target/release/invictus-telegram /bot

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /bot /usr/local/bin/invictus-telegram
COPY --chmod=755 tooling/scripts/secrets-env.sh /usr/local/bin/secrets-env
USER 65532:65532
EXPOSE 8082
ENTRYPOINT ["secrets-env", "invictus-telegram"]
