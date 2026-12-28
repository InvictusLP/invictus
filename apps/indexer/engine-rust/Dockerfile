FROM rust:1.96.1-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock rust-toolchain.toml ./
COPY packages/ packages/
COPY apps/indexer/engine-rust/ apps/indexer/engine-rust/
RUN cargo build --locked --release --bin invictus-indexer

FROM debian:bookworm-slim
COPY --from=build /src/target/release/invictus-indexer /usr/local/bin/
USER 65532:65532
ENTRYPOINT ["invictus-indexer"]
