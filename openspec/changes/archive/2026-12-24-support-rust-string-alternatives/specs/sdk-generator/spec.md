## ADDED Requirements

### Requirement: SDK-REQ-011 Support disjoint patterned string alternatives

Standalone Rust clients SHALL support a JSON string chosen from one pattern branch and one or more disjoint sets of string literals.

#### Scenario: SDK-SCN-030 Preserve the string wire representation

- **WHEN** a JSON body uses a patterned string and literal alternatives that do not match that pattern
- **THEN** shape mode represents the value as a string and preserves nullable wrappers
- **AND** strict mode checks all alternatives in requests, successes and modeled errors with the original constraints

#### Scenario: SDK-SCN-031 Reject overlapping string alternatives

- **WHEN** a literal also matches the pattern or the generator cannot establish disjointness
- **THEN** the generator reports the ambiguous branch before writing output
