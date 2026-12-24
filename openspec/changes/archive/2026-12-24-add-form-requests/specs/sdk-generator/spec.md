## ADDED Requirements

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
