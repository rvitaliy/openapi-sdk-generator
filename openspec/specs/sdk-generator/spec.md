# SDK generation

## Purpose

Generate reproducible TypeScript Fetch clients and Rust modules for the supported subset of OpenAPI 3.1 and 3.2. Keep the generator and its output usable outside the repository.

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

### Requirement: SDK-REQ-004 Publish stable releases

A stable GitHub release by the repository owner SHALL publish the verified package to npm using the dedicated workflow and a short-lived identity. A push, a tag alone, a draft, a prerelease or a manual rehearsal SHALL NOT publish.

#### Scenario: SDK-SCN-006 Validate the release candidate

- **WHEN** the owner releases a stable tag matching the package version on the main branch history
- **THEN** the workflow checks the project and packs the public SDK generator
- **AND** only the publishing job may request an identity token and publish the verified archive

#### Scenario: SDK-SCN-007 Reject invalid or stale releases

- **WHEN** the tag, package identity, target registry or version is invalid, or the release would move latest backwards
- **THEN** the release check fails without publishing
- **AND** a repeated release of an already published version never overwrites it

#### Scenario: SDK-SCN-008 Rehearse the workflow

- **WHEN** the owner runs the workflow manually on main
- **THEN** the same build and packaging checks run in read-only mode
- **AND** the publishing job is skipped

#### Scenario: SDK-SCN-012 Verify workflow dependencies before building

- **WHEN** CI or release verification starts
- **THEN** the verification job checks the action lockfile against upstream references before running the build
- **AND** an incomplete lockfile, a failed check or a warning blocks the build and any subsequent publication

#### Scenario: SDK-SCN-015 Verify the final npm archive

- **WHEN** a release or rehearsal packs the generator from the full checkout
- **THEN** the workflow checks the exact archive before passing its digest to another job
- **AND** only the manifest, README, license, executable, declarations and two runtime templates may appear, each exactly once as a regular file
- **AND** a missing, repeated or unexpected entry blocks the handoff and publication

#### Scenario: SDK-SCN-016 Confirm a public npm release

- **WHEN** npm accepts a new stable release
- **THEN** the confirmation job checks the anonymously downloaded archive against the tested digest and checks that npm lists SLSA provenance for that version
- **AND** missing provenance fails confirmation without attempting to publish again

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

### Requirement: SDK-REQ-006 Isolate compiler work from generated clients

The generator SHALL resolve validator dependencies by binding and emit declarations without requiring consumers of the generated Fetch client to install a compiler.

#### Scenario: SDK-SCN-013 Resolve references by binding

- **WHEN** a validator uses a shared helper and another function shadows its name or uses it as a property key
- **THEN** only the validator referencing the shared binding imports the helper
- **AND** schema literals and non-ASCII text are preserved

#### Scenario: SDK-SCN-014 Emit declarations for a client

- **WHEN** the generator builds an SDK package
- **THEN** it emits declarations for the generated TypeScript modules
- **AND** declaration errors identify the affected file and prevent publication of incomplete output
