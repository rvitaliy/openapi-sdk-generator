## Why

CI and release verification must use the same reviewed build tools. A runner upgrade also needs a workflow linter that understands the hosted image and checks shell commands consistently on developer machines.

## What Changes

- Update the hosted runner, mise action, mise and formatter.
- Verify the mise executable against a reviewed checksum in both workflows.
- Check workflow files and scripts offline with pinned Arbitre and ShellCheck versions. Provide an optional randomized test run to expose order dependencies.

## Impact

Keep release eligibility, npm identity, job permissions and existing action lock checks unchanged. No changes to SDK generation or public runtime requirements.
