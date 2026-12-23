import { chmod, copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';
import { writeDeclarations } from './src/typescript/declarations.ts';

const root = import.meta.dirname;
const dist = join(root, 'dist');
await mkdir(dist, { recursive: true });
await build({
  absWorkingDir: root,
  entryPoints: { generate: 'src/cli/main.ts' },
  outdir: dist,
  bundle: true,
  packages: 'external',
  platform: 'node',
  format: 'esm',
  target: 'esnext',
});
await chmod(join(dist, 'generate.js'), 0o755);
// The emitted SDK includes the editable TypeScript Fetch runtime.
for (const template of ['runtime.ts', 'projection-runtime.ts']) {
  await copyFile(join(root, 'src', 'typescript', template), join(dist, template));
}
await writeDeclarations(join(root, 'src'), ['index.ts'], () => join(dist, 'generate.d.ts'));
