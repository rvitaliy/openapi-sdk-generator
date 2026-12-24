## Decisions

Generate one adapter on `PreparedRequest` for the ureq profile. Take a parsed HTTP or HTTPS base URI and reuse only its scheme and authority. Reject missing origins and embedded credentials. Replace the path and query with the generated request target. Surface conversion failures without including header values.

Use ureq 3.6's re-exported HTTP types. Borrow serialized JSON as an optional byte slice. The send helper passes either a slice or the unit type to `Agent::run` so a GET has no body. Add the JSON media type only for a body and mark declared headers sensitive. The application can set authentication on the resulting request before sending it.

Keep timeouts, TLS, redirects, HTTP status policy, retry decisions, media type checks and bounded reads with the caller. Document the settings that preserve 3xx and HTTP errors for the existing decoders. Use the same code for shape and strict validation as portable clients.

## Verification

Check option parity and stale output with the installed package, compile and exercise both validation profiles on loopback with ureq defaults disabled, and check dependency isolation. Keep existing output manifests, conflict checks and other transports unchanged.
