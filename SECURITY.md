# Security policy

## Report a vulnerability

[Report a vulnerability privately on GitHub](https://github.com/rvitaliy/openapi-sdk-generator/security/advisories/new). Please keep security details out of public issues and pull requests.

Please include these details when available.

- The generator version or commit, target language and runtime versions. For generated code, include the version that produced it.
- The steps to reproduce the problem, ideally with a minimal synthetic OpenAPI document, command or API call.
- What you expected, what happened, which inputs an attacker can control and who could be affected.

Replace real endpoints and data with synthetic examples. Leave out credentials, personal data, private contracts and application source code.

## Scope and trust boundaries

Reports are welcome for the CLI, ESM API, generated TypeScript and Rust code, and the build and release process.

The generator expects trusted local OpenAPI documents. Generation must preserve unrelated files, and `--check` must leave output untouched. Please flag any way a contract or output manifest can cause unintended code execution or writes outside the selected output directory.

API responses can be untrusted. Checked TypeScript calls and Rust decoders must flag responses that violate the documented shape constraints they support. Raw Fetch calls return the original response. Rust callers handle network execution, authentication, TLS, timeouts, response size limits and media type checks. When reporting a validation issue, identify the call or decoder involved and explain how accepting the response could affect the application.
