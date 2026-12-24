## Decisions

Pin the Ubuntu image by release and use the Linux x64 executable digest for both mise installations. Verify the action lockfile before setup. Keep the publishing job separate from the checkout and continue using the npm CLI shipped with the pinned Node.js runtime.

Use Arbitre to recognize the hosted runner without a custom label exception. Check the full repository configuration offline, including Dependabot, and provide the same ShellCheck version locally and in CI. Limit mise tasks to project tool declarations and the system PATH. Keep randomized test order optional and reproducible by seed.

## Verification

Test workflow parity and checksum presence, validate the regenerated action lockfile locally and against upstream, and run setup, checks, examples, packing and isolated installation. Hosted runner execution and publishing are outside local verification.
