## Why

JavaScript can submit an empty form even when a contract requires at least one of several optional fields. Counting the input properties would also include fields that never reach the server.

## What Changes

Check the number of fields actually serialized by Fetch against the declared bounds before dispatch.

## Impact

The check applies to both Fetch call variants. JSON and Rust validation policies stay unchanged.
