import { generateClient } from '../../../../src/index.ts';

for (const check of [false, true]) {
  const options = {
    input: 'tests/rust/consumer/compatibility/contracts.yaml',
    target: 'rust',
    check,
  } as const;
  await generateClient({
    ...options,
    output: '.local/rust-external',
    rust: {
      transport: 'external',
      operations: { setPalette: { request: 'PaletteInput', response: 'Palette' } },
    },
  });
  await generateClient({ ...options, output: '.local/rust-compatibility' });
}
