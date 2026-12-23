## ADDED Requirements

### Requirement: SDK-REQ-005 Generate Rust modules

The CLI and ESM API SHALL support TypeScript, Rust and combined generation. TypeScript SHALL remain the default. Rust modules SHALL use the same validated operations and protect owned files.

#### Scenario: SDK-SCN-009 Build and decode a Rust request

- **WHEN** a consumer selects the Rust target for supported GET and POST operations
- **THEN** the generated module builds requests with typed inputs, headers, methods and paths
- **AND** decoders reject an unexpected success status, invalid JSON or a missing required field

#### Scenario: SDK-SCN-010 Select operations for an external transport

- **WHEN** a consumer supplies explicit operations and header signatures for a transport it owns
- **THEN** only those Rust endpoints and requested models are emitted
- **AND** unsupported headers, conflicting models and incompatible lookup schemas fail before publication

#### Scenario: SDK-SCN-011 Verify both outputs

- **WHEN** both targets are selected
- **THEN** the generator keeps separate manifests and rejects overlapping destinations
- **AND** check mode detects drift in either target without writing files
