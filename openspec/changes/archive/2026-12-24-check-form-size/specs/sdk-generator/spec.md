## ADDED Requirements

### Requirement: SDK-REQ-014 Enforce Fetch form size constraints

Fetch clients SHALL check minProperties and maxProperties on the encoded set of declared form fields.

#### Scenario: SDK-SCN-040 Check form size before dispatch

- **WHEN** a caller supplies fewer or more fields than a form permits
- **THEN** both Fetch call variants fail before request hooks and transport, without revealing field values
- **AND** only declared fields with a supplied string count, including empty strings
