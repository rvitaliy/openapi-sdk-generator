## Why

The expanded Rust renderer can break callers of the original success decoders and external DTOs. Error bodies that cannot be represented as a single type can stop generation. Schema composition can reject disjoint events and wire types alone can admit invalid payloads.

## What Changes

- Preserve released decoder and external model contracts. Retain raw errors when typed decoding is unavailable.
- Resolve disjoint alternatives after combining constraints and support nullable unions.
- Add opt-in strict request and response checks for bounds, lengths and uniqueness.

## Impact

Keep TypeScript, reqwest defaults, existing ownership and check mode. Use only synthetic inputs in tests. No release or new runtime dependency.
