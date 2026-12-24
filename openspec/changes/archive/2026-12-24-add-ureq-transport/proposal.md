## Why

Applications that use synchronous HTTP currently need to translate portable requests by hand. A ureq adapter lets them reuse the same prepared bytes for a retry and keep control of their HTTP agent.

## What Changes

- Accept `ureq` as a standalone Rust transport in the CLI and ESM API.
- Convert a prepared request into a native ureq request without sending it.
- Reuse the portable models, validation and status-specific response decoders.

## Impact

Only consumers selecting ureq need the ureq crate. Keep reqwest as the default and preserve portable, external and TypeScript output. No npm dependency or release is required.
