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

#### Scenario: SDK-SCN-032 Verify the build tool in CI and release jobs

- **WHEN** either verification job installs mise
- **THEN** both jobs select the same runner, action, exact mise release and SHA-256 digest of the executable
- **AND** an unexpected executable fails verification before project setup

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

### Requirement: SDK-REQ-007 Generate Rust clients for reusable contracts

The generator SHALL resolve supported local schemas for selected Rust operations, preserve their wire shape and diagnose unsupported selections before publishing output.

#### Scenario: SDK-SCN-017 Read a dotted resource

- **WHEN** a caller selects a GET with literal dots, string query parameters and a list of objects
- **THEN** request construction preserves the origin and path, escapes query values and omits absent parameters
- **AND** the response decoder respects keyword fields and enum spellings while rejecting unknown variants
- **AND** string literals containing non-ASCII characters or lacking letters and digits use distinct Rust variant names derived from their full sequence of Unicode code points

#### Scenario: SDK-SCN-018 Prepare a reusable JSON batch

- **WHEN** a caller selects the portable transport for a POST with nested references, tagged alternatives and nullable values
- **THEN** the generated module exposes the method, path and reusable serialized bytes without an HTTP dependency
- **AND** decoding distinguishes an empty acceptance from an unexpected status or malformed body

#### Scenario: SDK-SCN-019 Preserve structured fields

- **WHEN** a document contains optional fields, typed maps, closed empty objects, integer bounds, literals, compatible intersections or disjoint alternatives
- **THEN** Rust types preserve required presence, explicit null, wire names and supported integer ranges
- **AND** ambiguous unions, identifier collisions and recursive or unresolved references produce diagnostics before output is written

#### Scenario: SDK-SCN-020 Decode documented HTTP outcomes

- **WHEN** a response contract declares distinct empty, JSON, text, redirect or error statuses
- **THEN** a caller can distinguish each status, inspect headers and decode the declared representation separately from transport execution
- **AND** callers retain the original status and bytes when an intermediary returns an empty or malformed error

### Requirement: SDK-REQ-008 Preserve Rust callers and validate constrained values

Rust generation SHALL keep supported released callers source compatible, preserve documented errors and offer opt-in checks for constrained JSON bodies.

#### Scenario: SDK-SCN-021 Compile existing consumers

- **WHEN** an existing client matches JSON success decoder errors exhaustively or uses a string array with reqwest or an external transport
- **THEN** the same source compiles with regenerated models and decoders
- **AND** explicitly string-typed arrays retain their public string collection types for enum, oneOf and anyOf literals
- **AND** closed request objects with all fields required serialize in the declared required order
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

### Requirement: SDK-REQ-011 Support disjoint patterned string alternatives

Standalone Rust clients SHALL support a JSON string chosen from one pattern branch and one or more disjoint sets of string literals.

#### Scenario: SDK-SCN-030 Preserve the string wire representation

- **WHEN** a JSON body uses a patterned string and literal alternatives that do not match that pattern
- **THEN** shape mode represents the value as a string and preserves nullable wrappers
- **AND** strict mode checks all alternatives in requests, successes and modeled errors with the original constraints

#### Scenario: SDK-SCN-031 Reject overlapping string alternatives

- **WHEN** a literal also matches the pattern or the generator cannot establish disjointness
- **THEN** the generator reports the ambiguous branch before writing output

### Requirement: SDK-REQ-012 Generate URL-encoded form requests

The generator SHALL support a required POST body with only `application/x-www-form-urlencoded` and a closed object of declared string fields for Fetch and standalone Rust transports.

#### Scenario: SDK-SCN-033 Serialize a string form

- **WHEN** a caller supplies required strings and a subset of optional strings, including an empty string
- **THEN** the generated client sends the declared fields in normalized schema order, omits absent fields and sets the form content type once
- **AND** names and values use UTF-8 form encoding with spaces as plus signs and literal plus signs escaped
- **AND** query parameters stay in the URL while form values stay in the body

#### Scenario: SDK-SCN-034 Preserve validation and transport behavior

- **WHEN** a supported client prepares a form operation alongside a JSON operation
- **THEN** JSON requests and response decoding retain their existing behavior
- **AND** strict Rust validation checks the logical form before sending and the ureq adapter can borrow the same bytes again

#### Scenario: SDK-SCN-035 Reject unsupported form contracts

- **WHEN** a form uses mixed media, a custom encoding, an open object, a non-string field, an optional body, a method other than POST or the external Rust transport
- **THEN** generation fails before changing output files and identifies the operation

### Requirement: SDK-REQ-013 Preserve form inputs across supported clients

The generator SHALL preserve valid strings across runtimes and avoid unnecessary serialization of form data.

#### Scenario: SDK-SCN-036 Accept a plain record from another JavaScript realm

- **WHEN** a caller supplies a plain form object created in another realm
- **THEN** Fetch serializes its own declared fields as it does for a local record
- **AND** arrays and class instances are rejected

#### Scenario: SDK-SCN-037 Protect opaque strings

- **WHEN** a form name or value contains an isolated UTF-16 surrogate
- **THEN** generation rejects an invalid field name and the runtime rejects an invalid value before dispatch without exposing it in diagnostics
- **AND** supplementary characters encoded by valid surrogate pairs retain their value

#### Scenario: SDK-SCN-038 Delegate Rust form encoding

- **WHEN** a Rust client sends a form
- **THEN** the form_urlencoded serializer encodes the fields for each standalone transport
- **AND** clients without form operations keep their existing dependency requirements

#### Scenario: SDK-SCN-039 Validate a form before encoding

- **WHEN** a strict Rust client prepares a form
- **THEN** it validates the logical object without writing or reparsing a JSON byte buffer
- **AND** malformed fields and object constraints fail before dispatch without exposing input values

### Requirement: SDK-REQ-014 Enforce Fetch form size constraints

Fetch clients SHALL check minProperties and maxProperties on the encoded set of declared form fields.

#### Scenario: SDK-SCN-040 Check form size before dispatch

- **WHEN** a caller supplies fewer or more fields than a form permits
- **THEN** both Fetch call variants fail before request hooks and transport, without revealing field values
- **AND** only declared fields with a supplied string count, including empty strings

### Requirement: SDK-REQ-015 Detect impossible form field counts

The generator SHALL reject form field count bounds that cannot be satisfied with the declared writable fields.

#### Scenario: SDK-SCN-041 Check writable field counts

- **WHEN** a form requires more fields than it permits, more than can be sent, or fewer than the required fields allow
- **THEN** generation fails before changing either output and identifies the operation
- **AND** a permissive upper bound exceeding the total field count remains valid
