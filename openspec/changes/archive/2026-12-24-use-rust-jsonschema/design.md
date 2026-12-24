## Decisions

Embed only schemas used by the selected operations, after local reference resolution and directional projection. Share reusable Draft 2020-12 validators within a generated module, enable formats and disable external retrieval. Compile lazily and cache either outcome so unsupported checks fail closed without panicking. Keep schema failures distinct from invalid values and avoid including payloads in diagnostics. Continue decoding the original bytes with Serde to catch duplicate fields and preserve Rust wire types.

Use the same engine for strings in query parameters, headers and text responses. Preserve application control over network settings, HTTP errors without a modeled representation and the default shape profile. Preserve literal decoding for legacy string collections without introducing a schema dependency into shape mode.

## Verification

Run the existing Ajv corpus and assert explicit native expectations for the known differences. Exercise advanced expressions, invalid input and error reporting. Check both transports, the dependency tree, generated clients and an isolated npm installation.
