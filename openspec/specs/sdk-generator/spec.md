# TypeScript SDK generation

## Purpose

Generate reproducible Fetch clients for the supported subset of OpenAPI 3.1 and 3.2. Keep the generator and its output usable outside the repository.

## Requirements

### Requirement: SDK-REQ-001 Generate a client from a contract

The generator SHALL expose an ESM API and a CLI that generate equivalent TypeScript clients. Unsupported schema features SHALL produce a diagnostic.

#### Scenario: SDK-SCN-001 Install and run the tool

- **WHEN** a consumer installs the packed `@vitaliy.ryaboy/openapi-sdk-generator` and runs it against a supported contract
- **THEN** the CLI and the ESM API generate importable clients with equivalent response decoders
- **AND** the client includes the runtime needed to call the service

#### Scenario: SDK-SCN-002 Reject an unsupported schema

- **WHEN** a schema contains an unknown keyword
- **THEN** generation fails before replacing the existing output

### Requirement: SDK-REQ-002 Preserve ownership and check freshness

Regeneration SHALL maintain a record of owned files and preserve unrelated files. Check mode SHALL report drift without rewriting the output.

#### Scenario: SDK-SCN-003 Detect drift safely

- **WHEN** an input change makes the generated SDK stale
- **THEN** `--check` fails and leaves the working tree unchanged
- **AND** regeneration refreshes owned files and rejects collisions with unowned files

#### Scenario: SDK-SCN-005 Check an SDK from a different installation

- **WHEN** the same tool and dependencies are installed at different directory depths
- **THEN** the same contract produces identical validator chunks and passes the freshness check

### Requirement: SDK-REQ-003 Distinguish HTTP outcomes

Checked operations SHALL validate the status, media type and body contract of the response.

#### Scenario: SDK-SCN-004 Call the example service

- **WHEN** the observatory returns a valid star or a documented empty 404 response
- **THEN** the client returns an HTTP result with the original status
- **AND** a 200 response with a string in place of a numeric magnitude yields an invalid-response result
