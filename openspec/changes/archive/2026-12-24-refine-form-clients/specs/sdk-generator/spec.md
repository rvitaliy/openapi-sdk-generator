## ADDED Requirements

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
