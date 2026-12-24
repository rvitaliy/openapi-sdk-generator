## Why

A closed form can require more fields than a caller can send. Failing only at request time would leave callers with an unusable operation.

## What Changes

Reject invalid and contradictory field counts when reading the projected form contract.

## Impact

Both targets share the check. Valid contracts and generated output stay unchanged.
