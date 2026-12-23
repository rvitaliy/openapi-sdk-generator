# OpenAPI SDK Generator

[![Verify](https://github.com/rvitaliy/openapi-sdk-generator/actions/workflows/ci.yml/badge.svg)](https://github.com/rvitaliy/openapi-sdk-generator/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/rvitaliy/openapi-sdk-generator/blob/main/LICENSE)

Generate a typed TypeScript Fetch client from an OpenAPI 3.1 or 3.2 document. Each operation has a checked call, a raw Fetch call and a decoder for a response you have already read. The checked call distinguishes a documented HTTP error from a response that breaks the contract.

## Try it locally

Use [mise](https://mise.jdx.dev/) to install the pinned Node.js and pnpm versions and standalone tools (actionlint, OpenSpec, Oxfmt and Oxlint). Review `mise.toml` before trusting the checkout.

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

## Install the generator in a project

The generator requires Node.js 26.15.1 or newer. Install the [npm package](https://www.npmjs.com/package/@vitaliy.ryaboy/openapi-sdk-generator) as a development dependency. You can also inspect it on [npmx](https://npmx.dev/package/@vitaliy.ryaboy/openapi-sdk-generator).

```sh
pnpm add -D --save-exact @vitaliy.ryaboy/openapi-sdk-generator@0.1.0
pnpm exec openapi-client --input ./openapi.yaml --output ./generated --package-name my-sdk
pnpm exec openapi-client --input ./openapi.yaml --output ./generated --package-name my-sdk --check
```

Use the same options for generation and verification. Commit the ownership manifest `.openapi-client-files.json` alongside any checked-in generated files. The check fails for missing, changed or conflicting output and leaves the files untouched.

### Install from an archive

Download the versioned tarball and checksum from [GitHub Releases](https://github.com/rvitaliy/openapi-sdk-generator/releases) or build the tarball locally with `mise run pack`.

```sh
gh release download v0.1.0 --repo rvitaliy/openapi-sdk-generator --pattern '*.tgz' --pattern SHA256SUMS
shasum -a 256 --check SHA256SUMS
pnpm add -D ./vitaliy.ryaboy-openapi-sdk-generator-0.1.0.tgz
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

### Options

| Option                              | Effect                                                                                                                              |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `--input` and `--output`            | Read a local YAML or JSON document and write to a dedicated SDK directory.                                                          |
| `--package-name`                    | Name the generated private ESM package. Defaults to `generated-openapi-client`.                                                     |
| `--source-only`                     | Emit TypeScript sources and validator modules for an existing build pipeline. Keep this directory exclusively for generated output. |
| `--check`                           | Compare generated output with disk without updating it.                                                                             |
| `--schema-guard Star`               | Export a runtime guard for the named schema component. Repeat for more components.                                                  |
| `--parameter-guard getStar`         | Generate parameter validation for an operation.                                                                                     |
| `--request-body-guard createStar`   | Generate body validation for an operation with a supported request schema.                                                          |
| `--integrations tanstack-query,msw` | Add optional TanStack Query or Mock Service Worker modules. Supply the corresponding peer dependencies in the consuming app.        |

## Compatibility

Use trusted contracts with unique operation IDs and local schema references. The generator implements a [tested subset](openspec/specs/sdk-generator/spec.md) of OpenAPI and JSON Schema. Unsupported constructs such as unknown schema keywords can fail generation. Test your own contract before adopting the generated client.

Default output includes ESM targeting ES2022, type declarations, TypeScript sources and bundled validators. The client expects Fetch, URL and AbortSignal APIs, plus Blob or ReadableStream for binary or streaming operations. Import `getStarRaw` for the original Response, or `decodeGetStarResponse` to check data without sending another request.

## Development

Run `mise run verify` for the workflow, formatting, lint, type, specification, test and build checks. See [Contributing](CONTRIBUTING.md) for the test boundaries and package checks.

[MIT](LICENSE) © 2026 Vitaliy Ryaboy
