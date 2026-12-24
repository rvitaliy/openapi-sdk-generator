# Contributing

Start with the [contributor setup](README.md#contributing). Use the tool versions pinned in `mise.toml` and pnpm with the committed lockfile. Keep the public examples, tests, diagnostics and reports free of live endpoints, real API specifications, credentials and customer data.

Use `mise run setup` for a frozen install. This checkout requires pnpm 12.30.1 to keep a single dependency graph. The manifest rejects other package managers during development. For tools that ignore `devEngines`, a repository script checks the calling manager during preparation and before build, check, test and pack. Keep installation hooks out of the published package so consumers can choose their own package manager.

Use mise 2026.12.16 or newer. Tasks use tools declared by the project and programs on the system PATH. If you rely on a global mise tool such as `gh`, put it on the system PATH or declare it in your ignored `mise.local.toml`.

## Source layout

- `src/core/` reads and validates contracts, projects schemas and protects generated output.
- `src/typescript/` emits Fetch modules, response types, validators and optional integrations.
- `src/rust/` resolves selected schemas and emits reqwest, ureq or portable requests, models, typed headers and response decoders.
- `src/cli/` parses command-line arguments and calls the same `generateClient` API as ESM consumers.
- `src/index.ts` exposes the public options and coordinates both targets. The core imports neither renderer.

## Making a change

1. Read the [current behavior](openspec/specs/sdk-generator/spec.md) and relevant tests. For observable changes, describe the scenario first and keep its identifier stable. Add an OpenSpec proposal for larger changes.
2. Reproduce the issue with a minimal synthetic OpenAPI document. Check the generated API or execute a consumer rather than relying only on a snapshot. Include failure cases for unsupported or malformed input.
3. Edit TypeScript in `src/` and tests in `tests/`. Generated files in `dist/` and `.local/` are disposable. Format only the files you touched using `mise exec -- oxfmt --write <paths>`.
4. Run `mise run verify` and `mise run example`. For packaging changes also run `mise run pack` and install the archive in a clean project.
5. Explain the behavior change, any compatibility implications and the checks you ran in your pull request.

## Checks by area

`mise run test` discovers TypeScript test files recursively. `mise run verify` also compiles and runs the Rust fixtures in `tests/rust/consumer/`. The portable test runs with `--no-default-features` so an accidental reqwest dependency breaks compilation. Run one area with `mise exec -- node --test "tests/core/**/*.test.ts"`, replacing `core` with `typescript`, `rust` or `cli` as needed.

Run `mise run test-randomized` to find order-dependent tests. To reproduce a failure, substitute the printed seed in `mise exec -- node --test --test-random-seed=42 "tests/**/*.test.ts"`.

The Rust compatibility fixture compiles calls using the released decoder and external DTO types. The validation fixture uses Ajv on the original synthetic schema to compute expected results, then runs the same cases against the generated reqwest, ureq and portable clients. Add boundary cases there when extending Rust constraints.

| Area                                 | Focused check                                                                                       |
| ------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Generated Rust requests and decoders | `mise run rust-example`                                                                             |
| Contracts and file ownership         | `mise exec -- node --test "tests/core/**/*.test.ts"`                                                |
| Installed CLI and release controls   | `mise exec -- node --test "tests/cli/**/*.test.ts"`                                                 |
| Rust code generation                 | `mise exec -- node --test "tests/rust/**/*.test.ts"`                                                |
| Example and Fetch                    | `mise exec -- node --test tests/typescript/example.test.ts tests/typescript/transport.test.ts`      |
| Generation and regeneration          | `mise exec -- node --test tests/typescript/generate.test.ts tests/core/output.test.ts`              |
| Validators                           | `mise exec -- node --test tests/typescript/validators.test.ts tests/cli/standalone-package.test.ts` |
| Specification                        | `mise run spec-check`                                                                               |

Use `mise run setup` after checking out a changed lockfile. For dependency changes, use `mise exec -- pnpm add --save-exact` with the package and reviewed version, commit the lockfile and check `mise exec -- pnpm audit`. Keep lifecycle scripts disabled unless the change explicitly reviews their need.

## Compiler and runtime libraries

`mise run typecheck` uses the same TypeScript 7.1.2 package as the generator. Its compiler API resolves JavaScript bindings in an in-memory program and emits SDK declarations. Keep the platform-specific compiler binary available when installing the generator. Use `using` for native compiler resources and batch symbol lookups across the compiler boundary.

The generator also imports YAML, Ajv, ajv-formats and esbuild when it runs. Keep these libraries in `dependencies` so installed packages work without repository tooling. A default generated Fetch client needs none of these packages installed separately.

The [Rust consumer](tests/rust/consumer/Cargo.toml) keeps reqwest (`http`), ureq (`sync-http`) and jsonschema (`strict`) as separate features. Run `mise run rust-example` to test each transport with and without jsonschema. The [ureq tests](tests/rust/consumer/ureq.rs) use a temporary loopback listener with proxies disabled. Keep jsonschema's default features disabled for offline validation. Review [the format comparison cases](tests/rust/consumer/validation.ts) when updating jsonschema or ajv-formats.

## GitHub Actions

The [main branch ruleset](https://github.com/rvitaliy/openapi-sdk-generator/settings/rules/30372378) requires an up-to-date pull request, resolved conversations and a successful `verify` check from GitHub Actions. It blocks force pushes and deletion. Report vulnerabilities through the [security policy](SECURITY.md).

Keep [actions.lock](.github/workflows/actions.lock) in the same commit as the workflows it covers. The workflows use exact version tags. The lockfile records their reviewed commits, including transitive action dependencies.

`mise run workflow-check` runs Arbitre offline with warnings treated as failures. ShellCheck checks the workflow commands and the Rust test script. Dependabot waits seven days before proposing routine action version updates. Security updates are exempt.

Keep the verification jobs on the same hosted image and mise release. When changing mise, verify the release with `gh release verify v2026.12.16 --repo jdx/mise`, substituting the new tag. Copy the SHA-256 digest of the Linux x64 executable into both workflows. The action checks this pin in place of its automatic release checksum lookup. The archive has a different digest.

Install the [GitHub CLI extension](https://github.com/github/gh-actions-lock) once with `gh extension install github/gh-actions-lock --pin v0.5.1`. After changing a workflow or an action reference, run `mise run actions-lock` from the repository root. Review the workflow changes, locked commits and repository identities. Regenerate the file with the tool instead of editing it by hand.

Run `mise run actions-check` for the same upstream verification as CI and release builds. It requires GitHub access. For offline coverage only, run `mise exec -- gh actions-lock --verify-local --fail-on-warning`. Regular SDK development and tests do not require a GitHub login.

## Stable releases

1. Bump `version` in `package.json` to a new stable `X.Y.Z`. Update the install examples in the README. Run `mise run verify`, `mise run example` and `mise run pack`. Inspect the tarball and include the reviewed changes in `main`.
2. As `rvitaliy`, create a GitHub release for tag `vX.Y.Z` at that commit. Publish it as a stable release. The [release workflow](.github/workflows/publish.yml) also handles promoting a prerelease with a matching stable tag. A tag push alone, drafts and prereleases do not publish to npm. Use your own GitHub session. Events created by the default Actions token normally do not trigger a downstream workflow.
3. Watch **Actions → Publish to npm**. The first job checks the actor, release author, commit ancestry, versions, package identity and registry. It runs the full checks and builds an archive with mise and pnpm. Before handing off the archive, it checks that the seven reviewed files appear exactly once as regular files. This covers files present in the checkout but absent from the isolated package test. The release tag must match the package exactly. An existing version skips publishing. Older unpublished versions fail the check.
4. The isolated `publish` job downloads the tested artifact, verifies its SHA-256 and uses the npm CLI for trusted publishing with provenance and lifecycle scripts disabled. The job has no source checkout. A separate job verifies the anonymous download and checks that npm lists provenance for the released version. If confirmation fails, inspect the published version and retry only the failed job. Never create a replacement tag or upload the same version to work around a delay.

For a rehearsal, run `gh workflow run publish.yml --ref main` as the owner. It builds, tests, packs and checks the artifact transfer. It cannot publish, exercise OIDC or create a release. For a local simulation use `mise exec -- pnpm publish ./dist/<archive> --access public --dry-run`.

### Publisher configuration

- The npm package `@vitaliy.ryaboy/openapi-sdk-generator` trusts the GitHub repository `rvitaliy/openapi-sdk-generator`, workflow `publish.yml` and environment `npm` for direct publication. Keep the environment restricted to version tags (`v*.*.*`) and grant `id-token: write` only to the publishing job. No npm token is stored in GitHub.
- The [tag ruleset](https://github.com/rvitaliy/openapi-sdk-generator/settings/rules/30368441) limits tag creation, updates and deletion to the administrator. Keep the owner as the sole writer if only the owner should manage releases. GitHub allows other writers to manage releases on existing tags. Review app permissions and any future collaborator access separately.
- If the owner, repository or workflow changes, review the owner ID, tag rules, environment and [npm trusted publisher](https://docs.npmjs.com/trusted-publishers/) together. Changing the supported Node.js version also requires reviewing the pinned runtime in the publish job.
