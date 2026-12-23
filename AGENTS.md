# Working on OpenAPI SDK Generator

## Getting started

- Read [RTK.md](RTK.md), [README.md](README.md), [CONTRIBUTING.md](CONTRIBUTING.md) and any instructions that apply to the target directories. Check `rtk git status -sb` and relevant commits before editing.
- Establish the current state from Git, specifications, code, callers and tests. Start with targeted searches and expand as needed. Verify claims from earlier conversations against the current checkout. Report discrepancies and respect explicit user decisions.
- **Write everything in the project in English.** This includes code, comments, examples, program output, documentation, specifications, configuration, commit messages, pull requests, issues and releases. Reply in the user's language in chat. During long tasks, share brief updates on findings, blockers and next checks.
- Use requested and relevant skills that are available. Verify uncertain or version-sensitive behavior against official documentation. Keep new services, global hooks and dependencies out of unrelated changes.

## Codex and delegation

- Use `gpt-6.3-astra` for the orchestrator and every subagent. Verify the active model and available reasoning levels. Report discrepancies. Change the model only at the user's explicit request. The settings in [.codex/config.toml](.codex/config.toml) provide defaults.
- Choose reasoning effort independently for each assignment. Use `low` for simple checks, `medium` for ordinary tasks and `high` for complex, ambiguous or risky work. Explain higher levels and reconsider the choice if the assignment changes.
- Before delegating, state the model, reasoning level and reason. Set both explicitly. If a full-history fork prevents this, provide focused context with objectives, sources, constraints, assigned files, required checks and acceptance criteria.
- The orchestrator owns design decisions. Parallelize independent tasks and prevent concurrent writes to the same files. Each subagent inspects the relevant code and tests, flags unresolved decisions and reports changed files, checks, results and limitations. The orchestrator reviews the diff, validates the acceptance criteria and handles final checks and commits.

## Behavior and contracts

- Before changing observable behavior, read the [current specification](openspec/specs/sdk-generator/spec.md) and relevant proposals in `openspec/changes/`. Confirm that `rtk bypass mise x -- openspec context --json` identifies this checkout. List proposals with `rtk bypass mise x -- openspec list --json`.
- Describe the motivation, requirements, scenarios and technical decisions before implementing behavior. Keep `SDK-REQ` and `SDK-SCN` identifiers stable. Connect important scenarios to tests. Account for invalid input, compatibility, file ownership and conflicts. Keep hypotheses distinct from measurements. Archive only completed and verified work.
- Use strict TypeScript, ESM and existing abstractions. Fix generation at its source in `src/`. Do not edit generated output by hand. Check the CLI, ESM API, emitted code and downstream consumers. Keep tests independent of live services.
- Use synthetic contracts and examples in the public repository, shared logs and reports. Exclude credentials, internal addresses, personal data, machine-specific configurations and consumer source code.

## Verification

- Run commands from the repository root with RTK, mise and pnpm. Run `rtk bypass mise run setup` after checkout and after any lockfile change. Keep standalone CLIs such as OpenSpec, Oxfmt and Oxlint pinned in `mise.toml`, outside package dependencies. Use the pinned versions and one `pnpm-lock.yaml`. Review dependencies, lifecycle scripts, permissions and lockfile changes during updates.
- Mirror the source areas under `tests/core/`, `tests/typescript/`, `tests/rust/` and `tests/cli/`. Add focused tests and regression coverage where practical. Format only changed paths with `rtk bypass mise x -- oxfmt --write <paths>`. Avoid unrelated automated fixes.
- Start with the focused checks in CONTRIBUTING. For functional changes run `rtk test mise run verify` and `rtk test mise run example`. For packaging changes also run `rtk test mise run pack`, inspect the archive and install it in a clean project. Check exit codes.
- For documentation and instructions, check formatting, references and applicable commands. For OpenSpec, run strict validation with `rtk test mise run spec-check`. Verify runtime behavior separately. Fix failures introduced by the change and report pre-existing issues without weakening checks.

## Git and publishing

- Use `rtk gh` for GitHub operations, including reads, searches, issues and pull requests. Preserve unrelated work, including staged changes. Isolate concurrent changes in separate branches and worktrees.
- Unless the user requests otherwise, create one local commit per verified logical change with its tests and documentation. Stage only the intended files or hunks. Review `rtk bypass git diff --cached`, new files and `rtk git diff --cached --check`. Avoid empty commits. Use Conventional Commits with a short, imperative English subject.
- Verify the commit and final working tree. Report the short hash, actual checks, limitations and any remaining changes. Distinguish local results, hosted CI, GitHub releases and npm publication.
- Require explicit authorization for each destination before pushing, rewriting history, performing destructive operations or publishing. Keep credentials, tokens and access codes out of the repository and chat.
