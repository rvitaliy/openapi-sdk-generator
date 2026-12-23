# OpenAPI SDK Generator

[![Verify](https://github.com/rvitaliy/openapi-sdk-generator/actions/workflows/ci.yml/badge.svg)](https://github.com/rvitaliy/openapi-sdk-generator/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@vitaliy.ryaboy/openapi-sdk-generator.svg)](https://www.npmjs.com/package/@vitaliy.ryaboy/openapi-sdk-generator)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/rvitaliy/openapi-sdk-generator/blob/main/LICENSE)

Generate a **TypeScript Fetch client**, a **Rust reqwest module**, or both from one OpenAPI 3.1 or 3.2 document.

If a web app and a Rust service call the same API, you can maintain the request paths and data types in one place. Regenerate both clients when the contract changes and run `--check` in CI to catch stale code.

The generated clients also check responses at runtime. For example, the TypeScript client distinguishes a documented `404` from a `200 OK` whose JSON breaks the contract.

[Quick start](#quick-start) · [Generated files](#what-gets-generated) · [Rust](#rust-and-combined-output) · [ESM API](#generate-from-javascript) · [CLI options](#cli-options) · [Contributing](#contributing)

## Quick start

In your application directory, install the [npm package](https://www.npmjs.com/package/@vitaliy.ryaboy/openapi-sdk-generator) as a development dependency. The generator requires **Node.js 26.15.1 or newer**.

```sh
npm install --save-dev --save-exact @vitaliy.ryaboy/openapi-sdk-generator@0.2.0
```

Save the [observatory example](https://raw.githubusercontent.com/rvitaliy/openapi-sdk-generator/v0.2.0/examples/observatory.yaml) as `openapi.yaml` or use your own OpenAPI document. Generate the default TypeScript client in a dedicated directory.

```sh
npx openapi-client --input ./openapi.yaml --output ./generated
```

The client is ready to import from `./generated/index.js`. It includes TypeScript declarations and bundled validators, so the default client needs no runtime npm dependencies.

### Make a request

The observatory example defines `GET /stars/{id}` with the operation ID `getStar`. Save this as `demo.mjs` next to `openapi.yaml` and run `node demo.mjs`. The supplied Fetch function simulates the server.

```js
import { createClient, getStar } from './generated/index.js';

const client = createClient({
  baseUrl: 'https://example.invalid',
  fetch: async () => Response.json({ name: 'Vega', magnitude: 0.03 }),
});

const result = await getStar(client, { path: { id: 'vega' } });

if (result.kind === 'invalid-response') {
  console.error(result.status, result.reason);
} else if (result.status === 404) {
  console.log('Star not found');
} else {
  console.log(result.body.name); // Vega
}
```

Change `0.03` to `'unknown'` and the example prints `200 schema`. Return `new Response(null, { status: 404 })` and it prints `Star not found`. Network failures and cancellations reject the promise.

For a real API, set `baseUrl` to your server and omit the mock `fetch`. The exported function names come from your operation IDs.

## What gets generated

| Target                 | Files                                                          | What your application uses                                                                                                       |
| ---------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `typescript` (default) | `index.js`, `index.d.ts`, TypeScript sources and `validators/` | A typed Fetch client that checks the response status, media type and body at runtime.                                            |
| `rust`                 | `mod.rs`                                                       | Typed reqwest request builders, Serde models and decoders for documented success responses. Your application sends the requests. |
| `all`                  | `typescript/` and `rust/`                                      | Both outputs from the same document, each with its own file manifest.                                                            |

For the example above, `getStar` sends a checked request. Use `getStarRaw` to read the original `Response`, `decodeGetStarResponse` to validate data you already read, or `getStarUrl` to build the request path.

### Check for stale output in CI

Commit the generated files together with their `.openapi-client-files.json` manifest. After installing dependencies in CI, repeat the generation command with `--check`.

```sh
npx openapi-client --input ./openapi.yaml --output ./generated --check
```

The command exits with a nonzero status if files are missing, have changed or conflict with the expected output. It leaves them untouched. To update the client, resolve any conflicts and run the original command without `--check`.

## Rust and combined output

The [Rust profile](#compatibility) supports static paths, so the observatory example with `/stars/{id}` is TypeScript-only. Save the [weather stations example](https://raw.githubusercontent.com/rvitaliy/openapi-sdk-generator/v0.2.0/examples/stations.yaml) as `stations.yaml` to try both targets. It defines a GET and a JSON POST on `/stations`.

```sh
# Generate a module for a Rust crate.
npx openapi-client --target rust --input ./stations.yaml --output ./src/api

# Generate both clients and check them for drift.
npx openapi-client --target all --input ./stations.yaml --output ./sdk
npx openapi-client --target all --input ./stations.yaml --output ./sdk --check
```

By default, the generator includes every operation. Repeat `--rust-operation <operationId>` to limit the Rust module while keeping all TypeScript operations. With `--target all`, an unsupported Rust contract fails before either output is written. Each output directory handles file conflicts independently.

### Use the Rust module

The first command writes `src/api/mod.rs`. In a crate with reqwest 0.13 (feature `json`), serde 1 (feature `derive`) and serde_json 1, use this `src/main.rs` to build a request and decode a sample response without sending it.

```rust
mod api;

fn main() -> Result<(), api::DecodeError> {
    let client = reqwest::Client::new();
    let base = reqwest::Url::parse("https://example.invalid/").unwrap();
    let request = api::get_stations(&client, &base).build().unwrap();
    assert_eq!(request.url().path(), "/stations");

    let station = api::decode_get_stations(200, br#"{"name":"Valley","active":true}"#)?;
    assert!(station.active);
    Ok(())
}
```

Request builders replace the base URL's path, query and fragment. They mark generated header values as sensitive. Your application handles authentication, TLS, timeouts, response size limits and media type checks. Decoders take the status and body bytes and reject unexpected statuses or malformed data. See the [complete Rust example](tests/rust/consumer/stations.rs).

## Generate from JavaScript

Use the ESM API to run the generator from a build script. `generateClient` returns the number of operations. Set `check: true` to verify existing output.

```js
import { generateClient } from '@vitaliy.ryaboy/openapi-sdk-generator';

const count = await generateClient({
  input: './openapi.yaml',
  output: './generated',
});
console.log(count); // 1 for the observatory example
```

To put the two outputs in separate locations, pass `rust.output`. In this example `output` is the TypeScript directory itself. The web client includes both operations, and the Rust module includes only `getStations`.

```js
await generateClient({
  input: './stations.yaml',
  target: 'all',
  output: './web/sdk',
  rust: {
    output: './server/src/api',
    operations: { getStations: { response: 'Station' } },
  },
});
```

<details>
<summary>Use an existing Rust transport</summary>

For an existing Rust transport, `rust.transport: 'external'` emits route constants for the parent module's `Endpoint` type. Select operations explicitly. Map each sorted, lower-case header signature to a type prefix with `headerSignatures` (for example `{ 'x-trace?': 'Trace' }` for one optional header). An adapter using headers supplies `RequestHeaders`, `Failure` and `sensitive_header`.

In this mode `request` and `response` opt into DTOs, `names` renames nested models, `errorCodes` maps required error codes to HTTP statuses, and `lookupOf` or `absentLookupOf` checks the relationship with a paired operation.

</details>

## CLI options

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

Use trusted contracts with unique operation IDs and local schema references. The generator implements a [tested subset](openspec/specs/sdk-generator/spec.md) of OpenAPI and JSON Schema. Unsupported constructs such as unknown schema keywords can fail generation.

**TypeScript** output targets ES2022 and uses ESM. The client expects Fetch, URL and AbortSignal APIs, plus Blob or ReadableStream for binary or streaming operations.

**Rust** supports static GET and required JSON POST operations with lower camel case operation IDs, string header parameters and explicit JSON success responses. Use inline closed objects with required lower camel case fields. Supported shapes include strings, booleans, integers bounded to i32, nested objects, string enums, nullable fields using `anyOf`, tagged unions and selected arrays. Decoders check the transport shape. They do not enforce every JSON Schema constraint. Query and path parameters, recursive schemas, arbitrary maps, optional object fields and free-form numeric ranges are outside this profile.

## Other installation options

<details>
<summary>Install with pnpm</summary>

With pnpm 12, if strict build checks block the esbuild install script, you can explicitly skip that script. Merge this entry into `pnpm-workspace.yaml` for the version used by the generator.

```yaml
permissions:
  esbuild@0.28.2:
    build: false
```

```sh
pnpm add -D --save-exact @vitaliy.ryaboy/openapi-sdk-generator@0.2.0
pnpm exec openapi-client --input ./openapi.yaml --output ./generated
```

</details>

<details>
<summary>Install a release archive</summary>

Download the tarball and checksum from [GitHub Releases](https://github.com/rvitaliy/openapi-sdk-generator/releases) and verify the download before installing it.

```sh
gh release download v0.2.0 --repo rvitaliy/openapi-sdk-generator --pattern '*.tgz' --pattern SHA256SUMS
shasum -a 256 --check SHA256SUMS
npm install --save-dev ./vitaliy.ryaboy-openapi-sdk-generator-0.2.0.tgz
```

Keep the archive available to consumers of a local file dependency. You can also inspect the package on [npmx](https://npmx.dev/package/@vitaliy.ryaboy/openapi-sdk-generator).

</details>

## Contributing

To work on the generator itself, clone the repository. Review [mise.toml](mise.toml) before trusting the checkout. [mise](https://mise.jdx.dev/) installs the pinned Node.js, pnpm, Rust and development tools.

```sh
gh repo clone rvitaliy/openapi-sdk-generator
cd openapi-sdk-generator
mise trust
mise install
mise run setup
mise run example
mise run verify
```

`mise run example` generates and checks `.local/observatory-sdk`. Use `mise run rust-example` to run the Rust consumer tests and `mise run pack` to build a local archive. See the [contributing guide](CONTRIBUTING.md) for focused checks and release instructions.

## Sponsor this project

[Sponsor @rvitaliy on GitHub](https://github.com/sponsors/rvitaliy) to support development of OpenAPI SDK Generator.

[MIT](LICENSE) © 2026 Vitaliy Ryaboy
