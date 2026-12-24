## Decisions

Use the shared contract reader. Normalize local schema references and compatible intersections for selected Rust operations only, respecting request and response projections. Fail closed on cycles, conflicting constraints, ambiguous unions, ambiguous paths and identifier collisions. Keep the original JSON spellings independent of Rust identifiers.

Keep reqwest as the default. Add `--rust-transport portable` for standard-library request metadata and reusable JSON bytes with only Serde and serde_json. Keep the separate external ESM adapter contract. Callers own origins, credentials, limits, retries, redirects and network errors.

Retain the existing success decoder for JSON operations. Provide status-specific outcomes for documented errors and headers, with access to the caller's original bytes even on failure. Match exact statuses and reject malformed representations. Document constraints that remain caller responsibilities.

## Verification

Use synthetic fixtures and invalid inputs. Verify deterministic generation, selection, refusal before writes, CLI and ESM parity, compilation and execution in both Rust transports. Keep generated files disposable.
