## Why

Using a separate legacy compiler for SDK generation leaves the build and the published tool on different APIs. Use TypeScript 7.1.2 for both while keeping the generated client independent of the compiler.

## What Changes

- Migrate validator analysis and declaration emission to the TypeScript 7 API.
- Exercise the packaged generator and generated clients with the same compiler version.

## Impact

Keep the existing CLI, ESM API, Rust target and generated SDK interfaces. The generator needs the TypeScript package for its host platform.
