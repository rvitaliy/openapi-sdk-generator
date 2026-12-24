## ADDED Requirements

### Requirement: SDK-REQ-010 Generate synchronous ureq requests

The generator SHALL offer an opt-in ureq transport using the portable request and response types in both Rust validation modes. It SHALL preserve caller control of HTTP execution.

#### Scenario: SDK-SCN-027 Select ureq from either entry point

- **WHEN** a caller selects ureq from the CLI or ESM API for Rust or combined output
- **THEN** both entry points emit equivalent Rust modules without requiring reqwest or Tokio
- **AND** check mode detects a transport change without rewriting files or changing TypeScript output

#### Scenario: SDK-SCN-028 Adapt a prepared request

- **WHEN** a caller converts a prepared request using an HTTP or HTTPS base URI
- **THEN** the adapter preserves the origin, replaces the path and query, marks declared headers sensitive and borrows any JSON body for one attempt
- **AND** a missing origin, unsupported scheme or embedded credentials cause an error before I/O
- **AND** the caller can add authentication and reuse the original bytes for another attempt

#### Scenario: SDK-SCN-029 Decode responses from a synchronous agent

- **WHEN** the caller configures a ureq agent to return redirects and HTTP errors
- **THEN** the shared decoders distinguish an empty acceptance, a redirect and a typed HTTP error
- **AND** strict validation rejects invalid requests before sending them while shape mode remains independent of jsonschema

## MODIFIED Requirements

### Requirement: SDK-REQ-008 Preserve Rust callers and validate constrained values

Rust generation SHALL keep supported released callers source compatible, preserve documented errors and offer opt-in checks for constrained JSON bodies.

#### Scenario: SDK-SCN-021 Compile existing consumers

- **WHEN** an existing client matches JSON success decoder errors exhaustively or uses a string array in an external request
- **THEN** the same source compiles with regenerated models and decoders
- **AND** an unrepresentable HTTP error retains its status and raw body without blocking valid successes

#### Scenario: SDK-SCN-022 Compose nullable event alternatives

- **WHEN** a required discriminator is supplied by a compatible intersection or a tagged union is combined with null
- **THEN** the generated client accepts disjoint alternatives and preserves required presence
- **AND** ambiguous branches still fail before writing output

#### Scenario: SDK-SCN-023 Enforce selected constraints

- **WHEN** a caller enables strict Rust validation for a supported contract
- **THEN** the client rejects requests and responses that violate supported bounds, lengths or array uniqueness, including nested values
- **AND** valid values at the limits pass with all standalone transports and the CLI and ESM options agree

### Requirement: SDK-REQ-009 Validate string constraints in strict Rust clients

Strict Rust clients SHALL use offline Draft 2020-12 validators from the jsonschema crate for supported schema constraints, including patterns and the date, date-time, email, uri and uuid formats.

#### Scenario: SDK-SCN-024 Check strings on the wire

- **WHEN** a caller uses strict validation with any standalone transport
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
