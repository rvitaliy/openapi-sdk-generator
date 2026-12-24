## Decisions

Project the request schema before extracting declared fields in order. Require a closed object so that extra fields cannot accidentally cross the wire. Permit string constants, string enums, constrained strings and omitted optional fields. Reject other field types, custom encoding and multiple media types.

Use the URL Standard form serializer for Fetch and share the Rust byte encoder with query parameters. Keep the query and body separate. Validate strict Rust requests against the logical object before encoding. Portable requests carry the form content type in their headers, so adapters must respect that header. The external Rust profile cannot express this body representation and must reject it.

The caller controls credentials, origin, retry policy and response limits. The generator does not implement an authorization flow or persist sensitive values.
