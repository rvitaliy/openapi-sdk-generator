## Why

Form clients should accept plain records across JavaScript realms, preserve opaque strings, and avoid unnecessary conversions before a request is sent. The existing Rust implementation repeats encoding logic already provided by a small crate from the Rust URL project.

## What Changes

- Accept cross-realm records and fail before sending malformed UTF-16 form data.
- Use the form_urlencoded crate for Rust form bodies. Validate the logical object directly in strict mode.

## Impact

Only generated Rust modules containing form operations need the new direct dependency. Clients generated from existing JSON-only or query-only contracts retain their dependency requirements. Authorization and transport policy stay with callers.
