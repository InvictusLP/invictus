# The Rust API: one binary, public reads and accounts over HTTP. Built from the repository root:
#   docker build -f apps/api/rust/Dockerfile .
FROM rust:1.96.1-trixie@sha256:1f0dbad1df66647807e6952d1db85d0b2bda7606cb2139d82517e4f009967376 AS build
WORKDIR /repo
COPY Cargo.toml Cargo.lock ./
COPY apps apps
COPY packages packages
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/repo/target \
    cargo build -j 2 --locked --release -p invictus-api --features public-runtime --bin invictus-api \
    && cp target/release/invictus-api /api

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
# The public roots, which calls to the wallet vendor and the challenge are checked with.
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /api /usr/local/bin/invictus-api
USER 65532:65532
ENV INVICTUS_PUBLIC_HOST=0.0.0.0 INVICTUS_PUBLIC_PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s CMD ["invictus-api", "check"]
ENTRYPOINT ["invictus-api"]
