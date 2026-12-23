## Why

Projects that consume one contract from both Rust and TypeScript need the same operation selection and file checks without maintaining two copies of the parser.

## What Changes

- Add Rust and combined targets to the CLI and ESM API. Preserve the existing TypeScript defaults.
- Generate request builders and response decoders for a deliberately narrow JSON profile. Support consumer-owned transports with explicit operation and header mappings.
- Verify generated code in a separate Rust crate before publishing version 0.2.0.

## Impact

The npm package remains a Node.js tool. Only Rust consumers and contributors exercising the Rust example need a Rust toolchain.
