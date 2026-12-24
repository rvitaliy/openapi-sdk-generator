## ADDED Requirements

### Requirement: SDK-REQ-009 Validate string constraints in strict Rust clients

Strict Rust clients SHALL use offline Draft 2020-12 validators from the jsonschema crate for supported schema constraints, including patterns and the date, date-time, email, uri and uuid formats.

#### Scenario: SDK-SCN-024 Check strings on the wire

- **WHEN** a caller uses strict validation with either standalone transport
- **THEN** request builders and decoders enforce supported patterns and formats on nested JSON values, string parameters and typed text responses
- **AND** matching strings retain their original representation and nullable values can remain null

#### Scenario: SDK-SCN-025 Diagnose unrepresentable patterns

- **WHEN** a selected schema has a syntactically invalid pattern
- **THEN** generation fails with context before changing the output
- **AND** a valid pattern that the Rust engine cannot compile produces a validation error on use without accepting unchecked input or panicking

#### Scenario: SDK-SCN-026 Keep validation independent of transport

- **WHEN** a portable client uses strict validation
- **THEN** the generated module can run synchronously without HTTP, TLS, file retrieval or Tokio
- **AND** validators are reused and shape-only clients do not require the jsonschema crate
