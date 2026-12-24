## Why

The standalone generator rejects common OpenAPI operations such as a dotted GET path or a POST returning 202 without a body. A synchronous caller also needs to prepare and retry a request without linking an HTTP runtime.

## What Changes

- Expand the supported Rust schema subset and report unsupported constructs before writing files.
- Support query parameters, typed HTTP outcomes and an opt-in transport-independent Rust module.
- Compile and run generated consumers against synthetic contracts. Preserve TypeScript defaults, reqwest signatures for existing operations and the external adapter.

## Impact

Only Rust generation gains new options. Existing output ownership, selection and check-mode rules apply. No release or change to a consuming application is required.
