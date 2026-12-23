## ADDED Requirements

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
