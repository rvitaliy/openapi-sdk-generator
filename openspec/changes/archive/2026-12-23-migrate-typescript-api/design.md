## Decisions

Use the synchronous compiler API for isolated, in-memory analysis of generated JavaScript. Resolve identifiers by symbol, including shadowed bindings. Keep the emitted declarations and validators independent of the compiler installation path.

Reuse the compiler across related files and dispose of compiler resources on success and errors. Test the packed generator with lifecycle scripts disabled and compare generated SDKs to the previous implementation.
