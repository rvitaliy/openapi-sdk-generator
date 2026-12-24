## Why

Some endpoints accept a URL-encoded POST and return JSON. Clients currently need a separate request implementation even when the response model and HTTP transport are already supported.

## What Changes

- Accept a required, flat string form as the only request representation on POST.
- Generate the same wire format for Fetch, reqwest, portable and ureq clients.
- Reject unsupported encodings and shapes before writing output. Keep authentication and token handling in the caller.

## Impact

The shared contract reader, generated request builders, tests and usage guide change together. Existing JSON requests keep their API. No new runtime dependency is needed.
