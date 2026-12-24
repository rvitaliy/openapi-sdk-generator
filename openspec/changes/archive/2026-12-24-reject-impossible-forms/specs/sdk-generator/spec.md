## ADDED Requirements

### Requirement: SDK-REQ-015 Detect impossible form field counts

The generator SHALL reject form field count bounds that cannot be satisfied with the declared writable fields.

#### Scenario: SDK-SCN-041 Check writable field counts

- **WHEN** a form requires more fields than it permits, more than can be sent, or fewer than the required fields allow
- **THEN** generation fails before changing either output and identifies the operation
- **AND** a permissive upper bound exceeding the total field count remains valid
