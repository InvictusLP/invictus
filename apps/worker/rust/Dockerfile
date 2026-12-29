FROM rust:1.96.1-trixie@sha256:1f0dbad1df66647807e6952d1db85d0b2bda7606cb2139d82517e4f009967376 AS build
WORKDIR /repo
COPY Cargo.toml Cargo.lock ./
COPY apps apps
COPY packages packages
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/repo/target \
    cargo build -j 2 --locked --release -p invictus-worker --features dispatch-executable --bin invictus-worker \
    && cp target/release/invictus-worker /worker

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /worker /usr/local/bin/invictus-worker
COPY --chmod=755 infra/compose/probe.sh /usr/local/bin/probe
USER 65532:65532
HEALTHCHECK --interval=5s --timeout=3s --start-period=30s CMD ["probe", "8081", "/readyz"]
ENTRYPOINT ["invictus-worker"]
