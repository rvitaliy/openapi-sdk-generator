## Why

Strict validation should use a maintained implementation of JSON Schema. This keeps Rust clients aligned with their selected contract as support for regular expressions and formats evolves.

## What Changes

- Use the Rust jsonschema crate for strict checks on JSON and strings in both standalone transports.
- Keep default and external consumers independent of that crate and preserve Serde wire types.
- Test the Rust engine against the same examples used for TypeScript and document format differences.

## Impact

Only clients opting into strict validation need an extra Cargo dependency. Keep the public CLI and ESM options and preserve output ownership and freshness. No release.
