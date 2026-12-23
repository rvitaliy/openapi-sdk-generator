# RTK for agents

Prefix shell commands with `rtk` from the repository root. RTK compacts local command output. Keep user commands, the distributed package and CI independent of RTK.

```sh
rtk git status -sb
rtk git diff
rtk rg "generateClient" src tests
rtk gh repo view
rtk bypass mise x -- openspec context --json
rtk test mise x -- node --test tests/typescript/example.test.ts
rtk test mise run verify
rtk bypass git diff --cached
rtk git diff --cached --check
```

- Use `rtk test` for checks and `rtk err` when only errors and warnings matter. Always check the exit code. Use `rtk bypass` for instructions, JSON, full source, unfiltered diagnostics, machine-readable output and final review.
- `bypass` executes literal arguments directly. Use `mise x --` for the project environment and `mise run` for tasks. Avoid the deprecated `rtk proxy` alias, the removed `--ultra-compact` flag and `--skip-env`. `rtk run` passes literal arguments. Use `rtk run --shell <shell> -c '<script>'` for explicit shell evaluation and review the quoting.
- `rtk test` can buffer output until completion. When resuming, inspect the active process, its exit code or recorded result first. Avoid duplicate runs. Repeat a check when the inputs or environment change or no applicable result exists. Share progress during long checks.
- `rtk gain` measures output compression and excludes oversized outputs from its headline rate. Do not infer execution speed, code quality or actual cost from this metric. Pipelines, plugins, RTK delegation, LLM proxies and changes to hooks, routing or credentials require separate decisions. Review distribution licenses before switching editions.

See the [CLI guide](https://github.com/rtk-ai/rtk/blob/v1.0.0/README.md) and [release notes](https://github.com/rtk-ai/rtk/releases/tag/v1.0.0).
