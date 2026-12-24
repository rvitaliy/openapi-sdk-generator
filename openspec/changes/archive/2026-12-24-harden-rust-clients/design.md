## Decisions

Keep the original two-variant error type for JSON success decoders. Use a separate error type for extended decoding. Fall back only for unrepresentable HTTP error bodies, exposing their exact status and bytes, and fail closed for unsupported success schemas. Preserve the original string collection types used by existing Rust callers.

Apply shared object constraints before proving branches disjoint. Treat a null choice separately from object alternatives. Retain rejection of ambiguous unions and invalid references.

Offer shape checks by default and opt-in strict constraints on supported wire values. Validate before handing out a request and before returning a decoded value. Use Serde and serde_json, preserve JSON integer precision and avoid exposing data in diagnostics. Explicitly document supported constraints, performance trade-offs and limits.

## Verification

Compile and execute synthetic compatibility consumers and both standalone transports. Compare generated checks against JSON Schema using valid and invalid examples. Verify generation, selection, installed CLI, ESM API, freshness and the full repository suite.
