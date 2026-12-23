# Contributing

Start with the setup in the [README](README.md). Use the tool versions pinned in `mise.toml` and pnpm with the committed lockfile. Keep the public examples, tests, diagnostics and reports free of live endpoints, real API specifications, credentials and customer data.

## Making a change

1. Read the [current behavior](openspec/specs/sdk-generator/spec.md) and relevant tests. For observable changes, describe the scenario first and keep its identifier stable. Add an OpenSpec proposal for larger changes.
2. Reproduce the issue with a minimal synthetic OpenAPI document. Check the generated API or execute a consumer rather than relying only on a snapshot. Include failure cases for unsupported or malformed input.
3. Edit TypeScript in `src/` and tests in `tests/`. Generated files in `dist/` and `.local/` are disposable. Format only the files you touched using `mise exec -- pnpm exec oxfmt --write <paths>`.
4. Run `mise run verify` and `mise run example`. For packaging changes also run `mise run pack` and install the archive in a clean project.
5. Explain the behavior change, any compatibility implications and the checks you ran in your pull request.

## Checks by area

| Area                        | Focused check                                                                        |
| --------------------------- | ------------------------------------------------------------------------------------ |
| Example and Fetch           | `mise exec -- node --test tests/example.test.ts tests/transport.test.ts`             |
| Generation and regeneration | `mise exec -- node --test tests/generate.test.ts tests/package-sdk.test.ts`          |
| Validators                  | `mise exec -- node --test tests/validators.test.ts tests/standalone-package.test.ts` |
| Specification               | `mise exec -- pnpm run spec:check`                                                   |

Use `mise run setup` after checking out a changed lockfile. For dependency changes, use `mise exec -- pnpm add --save-exact` with the package and reviewed version, commit the lockfile and check `mise exec -- pnpm audit`. Keep lifecycle scripts disabled unless the change explicitly reviews their need.

## Release checks

Build from a clean, verified commit. Inspect the package with `tar -tzf <archive>` and run `mise exec -- pnpm publish ./dist/<archive> --access public --dry-run`. Confirm the package name, owner, version, license and tarball contents. The verification workflow has read-only repository access. Registry publication is a separate maintainer action.
