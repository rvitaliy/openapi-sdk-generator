## ADDED Requirements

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
- **AND** valid values at the limits pass with both standalone transports and the CLI and ESM options agree
