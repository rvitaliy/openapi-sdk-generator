# OpenAPI SDK Generator

[![Verify](https://github.com/rvitaliy/openapi-sdk-generator/actions/workflows/ci.yml/badge.svg)](https://github.com/rvitaliy/openapi-sdk-generator/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@vitaliy.ryaboy/openapi-sdk-generator.svg)](https://www.npmjs.com/package/@vitaliy.ryaboy/openapi-sdk-generator)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/rvitaliy/openapi-sdk-generator/blob/main/LICENSE)

Generate a TypeScript Fetch client, a Rust reqwest module or both from one OpenAPI 3.1 or 3.2 document. TypeScript remains the default. Each TypeScript operation has a checked call, a raw Fetch call and a decoder for a response you have already read. The checked call distinguishes a documented HTTP error from a response that breaks the contract.

## Try it locally

Use [mise](https://mise.jdx.dev/) to install the pinned Node.js, pnpm and Rust versions and standalone tools (actionlint, OpenSpec, Oxfmt and Oxlint). Review `mise.toml` before trusting the checkout.

```sh
gh repo clone rvitaliy/openapi-sdk-generator
cd openapi-sdk-generator
mise trust
mise install
mise run setup
mise run example
```

The example generates `.local/observatory-sdk` from [observatory.yaml](examples/observatory.yaml) and immediately checks it for drift. Try a call without running a server. Save this as `demo.mjs` at the repository root and run `mise exec -- node demo.mjs`.

```js
import { createClient, getStar } from './.local/observatory-sdk/index.js';

const client = createClient({
  baseUrl: 'https://example.invalid',
  fetch: async () => Response.json({ name: 'Vega', magnitude: 0.03 }),
});

const result = await getStar(client, { path: { id: 'vega' } });
if (result.kind === 'http' && result.status === 200) {
  console.log(result.body.name); // Vega
}
```

Try replacing `0.03` with `'unknown'`. The decoder returns `kind: 'invalid-response'`. A documented empty 404 response instead returns `kind: 'http'` with status 404. Fetch failures and cancellations reject the promise.

## Rust and combined output

Version 0.2.0 adds Rust generation. Run these examples at the repository root after setup. In a project with the generator installed, use `pnpm exec openapi-client` in place of `mise exec -- node src/cli/main.ts`.

```sh
mise run rust-example
mise exec -- node src/cli/main.ts generate --target rust --input examples/stations.yaml --output .local/api
mise exec -- node src/cli/main.ts generate --target all --input examples/stations.yaml --output .local/both
mise exec -- node src/cli/main.ts generate --target all --input examples/stations.yaml --output .local/both --check
```

`rust` writes `mod.rs` and a manifest in the output directory. `all` uses separate `typescript/` and `rust/` subdirectories. Repeat `--rust-operation <operationId>` to restrict Rust output while keeping every TypeScript operation. Generation defaults to all operations in the selected target. A Rust contract error is reported before either target is written. Each output directory has independent conflict detection and recovery. If a later write fails, resolve the conflict and rerun the command.

Add the generated module to a crate with reqwest 0.13 (feature `json`), serde 1 (feature `derive`) and serde_json 1. See the [complete Rust example](tests/rust/consumer/stations.rs) and [input document](examples/stations.yaml). The request builders replace the path, query and fragment of the supplied base URL. Callers own network execution, authentication, TLS, timeouts, response size limits and media type checks. Decoders take an exact status and bytes, and reject malformed response shapes. Header values are marked sensitive.

```rust
mod api;

fn example() -> Result<(), api::DecodeError> {
    let client = reqwest::Client::new();
    let base = reqwest::Url::parse("https://example.invalid/").unwrap();
    let pending = api::get_stations(&client, &base);
    let response = api::decode_get_stations(200, br#"{"name":"Valley","active":true}"#)?;
    assert!(response.active);
    drop(pending);
    Ok(())
}
```

The Rust profile supports static GET and required JSON POST operations with lower camel case operation IDs, string header parameters and explicit JSON success responses. Use inline closed objects with required lower camel case fields. Supported shapes include strings, booleans, integers bounded to i32, nested objects, string enums, nullable fields using `anyOf`, tagged unions and selected arrays. The Rust module checks transport shapes, not every JSON Schema constraint. Query and path parameters, recursive schemas, arbitrary maps, optional object fields and free-form numeric ranges are outside this profile.

## Install the generator in a project

The generator requires Node.js 26.15.1 or newer. Install the [npm package](https://www.npmjs.com/package/@vitaliy.ryaboy/openapi-sdk-generator) as a development dependency. You can also inspect it on [npmx](https://npmx.dev/package/@vitaliy.ryaboy/openapi-sdk-generator).

```sh
pnpm add -D --save-exact @vitaliy.ryaboy/openapi-sdk-generator@0.2.0
pnpm exec openapi-client --input ./openapi.yaml --output ./generated --package-name my-sdk
pnpm exec openapi-client --input ./openapi.yaml --output ./generated --package-name my-sdk --check
```

Use the same options for generation and verification. Commit the ownership manifest `.openapi-client-files.json` alongside any checked-in generated files. The check fails for missing, changed or conflicting output and leaves the files untouched.

### Install from an archive

Download the versioned tarball and checksum from [GitHub Releases](https://github.com/rvitaliy/openapi-sdk-generator/releases) or build the tarball locally with `mise run pack`.

```sh
gh release download v0.2.0 --repo rvitaliy/openapi-sdk-generator --pattern '*.tgz' --pattern SHA256SUMS
shasum -a 256 --check SHA256SUMS
pnpm add -D ./vitaliy.ryaboy-openapi-sdk-generator-0.2.0.tgz
```

Keep the archive available to consumers of a local file dependency.

### ESM API

```ts
import { generateClient } from '@vitaliy.ryaboy/openapi-sdk-generator';

const operations = await generateClient({
  input: './openapi.yaml',
  output: './generated',
  packageName: 'my-sdk',
  // Set check: true to verify an existing SDK.
});
console.log(operations);
```

To select operations and set custom paths, use `target: 'all'` with `rust.output`. In this form `output` is the TypeScript directory itself.

```ts
await generateClient({
  input: './examples/stations.yaml',
  target: 'all',
  output: './generated/web',
  rust: {
    output: './generated/api',
    operations: { getStations: { response: 'Station' } },
  },
});
```

For an existing Rust transport, `rust.transport: 'external'` emits route constants for the parent module's `Endpoint` type. Select operations explicitly. Map each sorted, lower-case header signature to a type prefix with `headerSignatures` (for example `{ 'x-trace?': 'Trace' }` for one optional header). An adapter using headers supplies `RequestHeaders`, `Failure` and `sensitive_header`. In this mode `request` and `response` opt into DTOs, `names` renames nested models, `errorCodes` maps required error codes to HTTP statuses, and `lookupOf` or `absentLookupOf` checks the relationship with a paired operation. Most consumers should use the default reqwest transport.

### Options

| Option                                 | Effect                                                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `--target typescript`, `rust` or `all` | Choose the output languages. Defaults to TypeScript.                                                                                |
| `--rust-operation getStations`         | Include the named operation in Rust. Repeat to select more operations.                                                              |
| `--input` and `--output`               | Read a local YAML or JSON document and write to a dedicated SDK directory.                                                          |
| `--package-name`                       | Name the generated private ESM package. Defaults to `generated-openapi-client`.                                                     |
| `--source-only`                        | Emit TypeScript sources and validator modules for an existing build pipeline. Keep this directory exclusively for generated output. |
| `--check`                              | Compare generated output with disk without updating it.                                                                             |
| `--schema-guard Star`                  | Export a runtime guard for the named schema component. Repeat for more components.                                                  |
| `--parameter-guard getStar`            | Generate parameter validation for an operation.                                                                                     |
| `--request-body-guard createStar`      | Generate body validation for an operation with a supported request schema.                                                          |
| `--integrations tanstack-query,msw`    | Add optional TanStack Query or Mock Service Worker modules. Supply the corresponding peer dependencies in the consuming app.        |

## Compatibility

Use trusted contracts with unique operation IDs and local schema references. The generator implements a [tested subset](openspec/specs/sdk-generator/spec.md) of OpenAPI and JSON Schema. Unsupported constructs such as unknown schema keywords can fail generation. Test your own contract before adopting the generated client.

Default output includes ESM targeting ES2022, type declarations, TypeScript sources and bundled validators. The client expects Fetch, URL and AbortSignal APIs, plus Blob or ReadableStream for binary or streaming operations. Import `getStarRaw` for the original Response, or `decodeGetStarResponse` to check data without sending another request.

## Development

Run `mise run verify` for the workflow, formatting, lint, type, specification, test and build checks. See [Contributing](CONTRIBUTING.md) for the test boundaries and package checks.

## Sponsor this project

[Sponsor @rvitaliy on GitHub](https://github.com/sponsors/rvitaliy) to support development of OpenAPI SDK Generator.

[MIT](LICENSE) © 2026 Vitaliy Ryaboy
