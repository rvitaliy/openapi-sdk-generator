# OpenAPI SDK Generator

[![Verify](https://github.com/rvitaliy/openapi-sdk-generator/actions/workflows/ci.yml/badge.svg)](https://github.com/rvitaliy/openapi-sdk-generator/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@vitaliy.ryaboy/openapi-sdk-generator.svg)](https://www.npmjs.com/package/@vitaliy.ryaboy/openapi-sdk-generator)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/rvitaliy/openapi-sdk-generator/blob/main/LICENSE)

Generate a **TypeScript Fetch client**, a **Rust module**, or both from one OpenAPI 3.1 or 3.2 document.

If a web app and a Rust service call the same API, you can maintain the request paths and data types in one place. Regenerate both clients when the contract changes and run `--check` in CI to catch stale code.

The generated clients also check responses at runtime. For example, the TypeScript client distinguishes a documented `404` from a `200 OK` whose JSON breaks the contract.

[Quick start](#quick-start) · [Generated files](#what-gets-generated) · [Rust](#rust-and-combined-output) · [ESM API](#generate-from-javascript) · [CLI options](#cli-options) · [Contributing](#contributing)

## Quick start

In your application directory, install the [npm package](https://www.npmjs.com/package/@vitaliy.ryaboy/openapi-sdk-generator) as a development dependency. The generator requires **Node.js 26.15.1 or newer**.

```sh
npm install --save-dev --save-exact @vitaliy.ryaboy/openapi-sdk-generator@0.4.0
```

Save the [observatory example](https://raw.githubusercontent.com/rvitaliy/openapi-sdk-generator/v0.4.0/examples/observatory.yaml) as `openapi.yaml` or use your own OpenAPI document. Generate the default TypeScript client in a dedicated directory.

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

| Target                 | Files                                                          | What your application uses                                                                                 |
| ---------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `typescript` (default) | `index.js`, `index.d.ts`, TypeScript sources and `validators/` | A typed Fetch client that checks the response status, media type and body at runtime.                      |
| `rust`                 | `mod.rs`                                                       | Serde models and response decoders with async reqwest, synchronous ureq or transport-independent requests. |
| `all`                  | `typescript/` and `rust/`                                      | Both outputs from the same document, each with its own file manifest.                                      |

For the example above, `getStar` sends a checked request. Use `getStarRaw` to read the original `Response`, `decodeGetStarResponse` to validate data you already read, or `getStarUrl` to build the request path.

### Check for stale output in CI

Commit the generated files together with their `.openapi-client-files.json` manifest. After installing dependencies in CI, repeat the generation command with `--check`.

```sh
npx openapi-client --input ./openapi.yaml --output ./generated --check
```

The command exits with a nonzero status if files are missing, have changed or conflict with the expected output. It leaves them untouched. To update the client, resolve any conflicts and run the original command without `--check`.

## Rust and combined output

The [Rust profile](#compatibility) supports static paths, so the observatory example with `/stars/{id}` is TypeScript-only. Save the [weather stations example](https://raw.githubusercontent.com/rvitaliy/openapi-sdk-generator/v0.4.0/examples/stations.yaml) as `stations.yaml` to try both targets. It defines a GET and a JSON POST on `/stations`.

```sh
# Generate a module for a Rust crate.
npx openapi-client --target rust --input ./stations.yaml --output ./src/api

# Generate both clients and check them for drift.
npx openapi-client --target all --input ./stations.yaml --output ./sdk
npx openapi-client --target all --input ./stations.yaml --output ./sdk --check
```

The Rust examples below use the same output directory. Choose one transport for each module. Regenerating the module with another transport replaces its generated files.

By default, the generator includes every operation. Repeat `--rust-operation <operationId>` to limit the Rust module while keeping all TypeScript operations. With `--target all`, an unsupported Rust contract fails before either output is written. Each output directory handles file conflicts independently.

### Use the Rust module with reqwest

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

Request builders replace the base URL's path, query and fragment. They mark generated header values as sensitive. Your application handles authentication, TLS, timeouts, response size limits and media type checks. See the [reqwest example](tests/rust/consumer/stations.rs).

### Send synchronous requests with ureq

Choose `ureq` for blocking HTTP without reqwest or Tokio. In the ESM API, set `rust: { transport: 'ureq' }`. In the consuming crate, add `ureq = "3.6"` alongside serde 1 with `derive` and serde_json 1. Select the TLS features appropriate for your service.

```sh
npx openapi-client --target rust --rust-transport ureq \
  --input ./stations.yaml --output ./src/api
```

With the generated module imported as `api`, reuse a [ureq agent](https://docs.rs/ureq/3.6.0/ureq/struct.Agent.html) across calls. Replace the example origin with a trusted HTTP or HTTPS origin. Set `http_status_as_error(false)` to decode documented 4xx and 5xx responses and `max_redirects(0)` to inspect redirects.

```rust
let agent = ureq::Agent::config_builder()
    .timeout_global(Some(std::time::Duration::from_secs(5)))
    .http_status_as_error(false)
    .max_redirects(0)
    .build()
    .new_agent();
let base = "https://example.invalid".parse::<ureq::http::Uri>().unwrap();
let prepared = api::get_stations().unwrap();
let request = prepared.as_ureq_request(&base).unwrap();
let mut response = api::send_ureq(&agent, request)?;
let status = response.status().as_u16();
let bytes = response.body_mut().with_config().limit(1_048_576).read_to_vec()?;
let station = api::decode_get_stations(status, &bytes);
```

`as_ureq_request` replaces the base path and query, rejects embedded credentials and sets the content type for JSON or form POSTs. Each attempt borrows the same serialized bytes from `prepared`. Only retry when the operation is safe to repeat. See the [loopback tests](tests/rust/consumer/ureq.rs) for typed errors, redirects and retries.

For authentication, make `request` mutable and insert a sensitive header with `request.headers_mut()`. Keep automatic redirects disabled when sending credentials and check the destination before forwarding custom headers. Avoid logging the request because the query and body can contain sensitive data.

### Prepare a request without an HTTP dependency

```sh
npx openapi-client --target rust --rust-transport portable \
  --input ./stations.yaml --output ./src/api
```

In the ESM API, set `rust: { transport: 'portable' }`. For this JSON example the module needs only serde 1 with `derive` and serde_json 1. It works in synchronous code without reqwest, Tokio or TLS.

```rust
let station = api::CreateStationRequest { name: "Hill", active: true };
let headers = api::CreateStationHeaders { x_trace: Some("example") };
let request = api::create_station(&station, headers).unwrap();
assert_eq!((request.method, request.path.as_str()), ("POST", "/stations"));
let bytes = request.body.as_deref().unwrap();
assert_eq!(serde_json::from_slice::<serde_json::Value>(bytes).unwrap()["name"], "Hill");
```

`PreparedRequest` owns the path including the encoded query, headers and optional body bytes. Choose a trusted origin, add credentials and set `Content-Type: application/json` when sending JSON. Form requests already carry their content type in `headers`. Apply your own timeout and retry policy. When a retry is safe, reuse the same bytes. Treat headers and body as sensitive. See the [synchronous consumer tests](tests/rust/consumer/portable.rs).

### Send a URL-encoded form

Declare a required POST body with a single media type. Fetch, reqwest, ureq and portable clients select the encoder from the contract. For Rust modules containing form requests, add `form_urlencoded = "1.2"` to your Cargo dependencies. JSON and query-only modules keep their existing dependencies.

```yaml
requestBody:
  required: true
  content:
    application/x-www-form-urlencoded:
      schema:
        type: object
        additionalProperties: false
        required: [code, grant_type]
        properties:
          code: { type: string, minLength: 1 }
          grant_type: { const: authorization_code }
          scope: { type: string }
```

Pass plain strings. For example, `code` set to `a+b c` produces `code=a%2Bb+c&grant_type=authorization_code` when the caller supplies the declared grant type and omits `scope`. An empty scope adds `&scope=`. Only declared fields enter the body, in normalized property order. Query parameters remain in the URL. Fetch exposes the encoded string to `beforeRequest`, so avoid logging it.

Use a flat, closed object with string fields, including string constants and enums. The generator rejects nested values, nullable fields, arrays, multiple representations, custom `encoding` and form operations selected for the external Rust adapter. In strict Rust mode the builder checks the logical object directly before encoding, without a JSON byte round trip.

Fetch accepts plain records from other JavaScript realms, such as an iframe. It rejects strings containing unpaired UTF-16 surrogates before sending the request so the encoder cannot silently replace them. Both Fetch call variants enforce `minProperties` and `maxProperties` on the fields sent. Use a request body guard to validate untrusted input against the full schema.

The [sample token exchange](tests/rust/consumer/contracts.yaml) and [Rust caller](tests/rust/consumer/form.rs) show a form with a JSON response. The application still handles the authorization flow, PKCE verifier, credential storage, token checks and expiration.

### Decode an HTTP response

Your application handles network errors. Bound the response stream before decoding and choose the decoder for your use case.

- `decode_get_stations(status, bytes)` returns the shared JSON success model. It retains the original two error variants, `DecodeError::Status` and `DecodeError::Json`. Callers can keep matching them exhaustively.
- `decode_get_stations_outcome(&raw)` handles all documented exact statuses, including typed error bodies. Build `api::RawResponse { status, headers, bytes }` with borrowed header pairs and body bytes. The original data remains available if a gateway returns an empty or malformed JSON error. Outcome decoders and success decoders for text, empty or mixed responses use `OutcomeDecodeError`.
- If a documented 4xx or 5xx offers several media types or its body cannot be modeled in Rust, the corresponding outcome carries the original bytes, for example `Status409(Vec<u8>)`. The caller decides how to read them using the response headers. A malformed body for a supported model still produces a decoding error. Unsupported successes, invalid references and naming conflicts fail generation.
- To inspect a redirect, disable automatic following in your HTTP client. Match `Status303` and use `raw.header("location")` for the first case-insensitive match. Validate the destination before following it.

The [combined fixture](tests/rust/consumer/contracts.yaml) covers typed JSON errors, UTF-8 text, redirects and the difference between an empty body, JSON `null` and `{}`.

### Enforce Rust value constraints

The default `shape` mode preserves the released request signatures and checks the wire types when decoding. For example, an `i32` can hold `101` even if a field has `maximum: 100`. To reject that value before sending a request or returning a decoded result, enable `strict` when generating the module.

```sh
npx openapi-client --target rust --rust-validation strict \
  --input ./stations.yaml --output ./src/api
```

In the ESM API use `rust: { validation: 'strict' }` with reqwest, ureq or portable. Add the following dependency to the consuming crate alongside serde and serde_json.

```toml
[dependencies]
jsonschema = { version = "0.67", default-features = false }
```

In this mode all request builders return a `Result` with `PrepareError`. For example, call `api::get_stations(&client, &base)?.build()?` in a function that handles both errors. The external adapter keeps its own validation policy.

The generated module uses [jsonschema](https://docs.rs/jsonschema/0.67.0/jsonschema/) with Draft 2020-12 and format checks enabled. It embeds the resolved request and response schemas, builds each distinct validator on first use and reuses it. Validation runs synchronously with external retrieval disabled. The portable client needs no HTTP, TLS or Tokio dependency. Shape mode needs no jsonschema dependency.

Validation covers JSON bodies, form objects, query parameters, headers and typed text responses, including modeled HTTP errors. It checks bounds, multiples, lengths, uniqueness, object property counts, literals, patterns and formats across nested references, nullable fields, maps and variants. For example, `^[A-Z]{2}-[0-9]+$` matches a complete identifier and `format: date` rejects `2023-02-29`. See the [executable examples](tests/rust/consumer/validation.rs).

Checks run in generated request builders and decoders. Serializing a DTO directly with Serde bypasses them. JSON validation reads a temporary `serde_json::Value`. The client reuses serialized request bytes and decodes responses from the original bytes to preserve Serde's duplicate-field errors. Bound the body size before decoding.

<details>
<summary>Pattern and format compatibility with TypeScript</summary>

The generator checks ECMAScript Unicode pattern syntax. Rust delegates matching to jsonschema, including lookaround, backreferences and Unicode properties. If the Rust engine cannot compile a valid expression, the affected builder or decoder returns an error on use. A failed compilation is cached as well.

The supported formats are `date`, `date-time`, `email`, `uri` and `uuid`. Rust and TypeScript use their respective engines' rules. The [comparison tests](tests/rust/consumer/validation.ts) cover differences including single-label email domains, UUIDs with a URN prefix, leap seconds with offsets and zero-padded IPv4 octets in IPv6 literals. Prefer canonical representations across languages.

</details>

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
| `--rust-transport`                     | Choose `reqwest` (default), [`ureq`](#send-synchronous-requests-with-ureq) or `portable` for `rust` and `all`.                      |
| `--rust-validation shape` or `strict`  | Keep the default wire shape checks or [enforce value constraints](#enforce-rust-value-constraints) for any standalone transport.    |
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

**Rust** supports static GET and required POST operations with JSON or [URL-encoded forms](#send-a-url-encoded-form) and lower camel case operation IDs. The reqwest, ureq and portable profiles share these rules.

- Literal dots in paths are supported. Path templates, traversal segments, encoded or ambiguous paths are rejected. Header and form-style query parameters can be required or optional strings. Rust-only selection skips unrelated operations and unused components.
- Local `#/components/schemas/Name` references can appear inside properties, arrays, maps and composition branches. Compatible `allOf` refinements can supply a required discriminator. A nullable union can wrap a referenced or inline set of disjoint object variants. Recursive references and ambiguous request or success alternatives fail generation.
- JSON strings can use `oneOf` or `anyOf` with a pattern and separate literal values. For example, `^ST-[0-9]+$` and `"automatic"` are disjoint. The generator rejects a literal matching the pattern and does not infer disjointness between two patterns. Shape mode uses a string. Strict mode checks the full union with jsonschema.
- Use closed objects for requests. An empty closed object represents `{}`. Response objects with declared properties and omitted `additionalProperties` ignore unknown keys. A map with only a typed `additionalProperties` becomes a `BTreeMap`. Arrays can contain objects and primitives.
- Lower camel case and snake case fields retain their JSON names. For example, `use` becomes `use_` in Rust. String, integer and boolean literals preserve their wire values. Optional nullable fields use `Option<Option<T>>` for absence, explicit null and a value. Required nullable fields must be present.
- Integers use `i32` when the declared range fits. Larger nonnegative ranges use `u32` through 4,294,967,295 and `u64` above that or without an upper bound. Other integers use `i64`. Bounds and integer literals must be safe JavaScript integers. Strict mode also requires a positive safe integer for `multipleOf`. Decoding rejects overflow of the chosen Rust type.
- Declare one representation per exact success status and at least one 2xx or a 303. Supported bodies include JSON, UTF-8 `text/plain` and `text/html`, and absent content. Ranges and `default` stay on the raw status path. Text schemas support string literals and enums, plus lengths, patterns and formats in strict mode.

In shape mode, callers enforce bounds within the Rust type, lengths, uniqueness, JSON string patterns and formats, and parameter values. The [external adapter](#generate-from-javascript) keeps its existing reqwest-based endpoint and header conventions. It and the default reqwest client continue to expose string arrays as `&[String]` on input and `Vec<String>` on output, including arrays with enumerated string items.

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
pnpm add -D --save-exact @vitaliy.ryaboy/openapi-sdk-generator@0.4.0
pnpm exec openapi-client --input ./openapi.yaml --output ./generated
```

</details>

<details>
<summary>Install a release archive</summary>

Download the tarball and checksum from [GitHub Releases](https://github.com/rvitaliy/openapi-sdk-generator/releases) and verify the download before installing it.

```sh
gh release download v0.4.0 --repo rvitaliy/openapi-sdk-generator --pattern '*.tgz' --pattern SHA256SUMS
shasum -a 256 --check SHA256SUMS
npm install --save-dev ./vitaliy.ryaboy-openapi-sdk-generator-0.4.0.tgz
```

Keep the archive available to consumers of a local file dependency. You can also inspect the package on [npmx](https://npmx.dev/package/@vitaliy.ryaboy/openapi-sdk-generator).

</details>

## Contributing

To work on the generator itself, clone the repository. Review [mise.toml](mise.toml) before trusting the checkout. Use [mise](https://mise.jdx.dev/) 2026.12.16 or newer to install the pinned Node.js, pnpm, Rust and development tools.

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
