#!/bin/sh
set -eu

cd "$(dirname "$0")/../.."
node src/generate.ts --target rust --input examples/stations.yaml --output .local/stations-sdk
node src/generate.ts --target rust --input examples/stations.yaml --output .local/stations-sdk --check
cargo test --locked --manifest-path tests/rust-consumer/Cargo.toml --target-dir .local/rust-consumer
