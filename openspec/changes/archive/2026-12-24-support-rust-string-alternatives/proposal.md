## Why

A JSON field can allow either an identifier matching a pattern or a literal such as `"automatic"`. Existing Rust generation cannot prove these string alternatives are disjoint, even when the literal falls outside the pattern.

## What Changes

- Recognize a patterned string with disjoint string literals in JSON bodies.
- Represent the field as a string and retain the resolved alternatives for strict validation.
- Reject ambiguous alternatives before writing output.

## Impact

Apply this to reqwest, ureq and portable clients. Preserve existing literal enums, nullable types, TypeScript output and external adapters.
