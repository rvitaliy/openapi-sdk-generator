## Decisions

Parse once, then render the selected Rust operations before writing either target. Keep the two ownership manifests separate. Reject overlapping destinations. Publication is atomic within each directory, not across filesystems.

Use a self-contained Rust module for CLI consumers. Inject a reqwest client and server URL and leave execution to the application. Check the exact success status and deserialize JSON with Serde. Support a separate ESM mode for adapters that own their transport and explicitly map permitted header sets. Keep specific names, endpoints and credentials out of the generator.

## Limits

Only static GET and required JSON POST operations, string headers and the documented inline schema subset are supported for Rust. Fail unsupported selections explicitly. Existing TypeScript operations can remain outside the selected subset.
