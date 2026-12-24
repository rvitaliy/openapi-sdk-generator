## ADDED Requirements

### Requirement: SDK-REQ-007 Generate Rust clients for reusable contracts

The generator SHALL resolve supported local schemas for selected Rust operations, preserve their wire shape and diagnose unsupported selections before publishing output.

#### Scenario: SDK-SCN-017 Read a dotted resource

- **WHEN** a caller selects a GET with literal dots, string query parameters and a list of objects
- **THEN** request construction preserves the origin and path, escapes query values and omits absent parameters
- **AND** the response decoder respects keyword fields and enum spellings while rejecting unknown variants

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
