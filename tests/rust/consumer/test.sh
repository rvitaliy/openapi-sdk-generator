#!/bin/sh
set -eu

cd "$(dirname "$0")/../../.."
node src/cli/main.ts --target rust --input examples/stations.yaml --output .local/stations-sdk
node src/cli/main.ts --target rust --input examples/stations.yaml --output .local/stations-sdk --check
generate_contracts() {
  set -- --target rust --rust-transport "$1" --rust-validation "${2:-shape}" \
    --input tests/rust/consumer/contracts.yaml --output ".local/rust-$1${2:+-$2}"
  node src/cli/main.ts "$@"
  node src/cli/main.ts "$@" --check
}
generate_contracts reqwest
generate_contracts portable
generate_contracts ureq
generate_contracts ureq strict

node tests/rust/consumer/compatibility/generate.ts
node tests/rust/consumer/validation.ts
set -- --locked --manifest-path tests/rust/consumer/Cargo.toml --target-dir .local/rust-consumer
cargo test "$@" --test stations --test http --test compatibility
cargo test "$@" --no-default-features --test portable
cargo test "$@" --no-default-features --features sync-http --test ureq
cargo test "$@" --features strict --test validation
cargo test "$@" --no-default-features --features strict --test validation
cargo test "$@" --no-default-features --features sync-http,strict --test ureq --test validation
