import { fileURLToPath } from 'node:url';
import typescript from 'typescript/package.json' with { type: 'json' };

export const compiler = fileURLToPath(
  new URL(typescript.bin.tsc, import.meta.resolve('typescript/package.json')),
);
