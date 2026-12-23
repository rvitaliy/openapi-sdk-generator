import { chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';
import ts from 'typescript';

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
const declaration = ts.transpileDeclaration(await readFile(join(root, 'src', 'index.ts'), 'utf8'), {
  fileName: 'index.ts',
  compilerOptions: { isolatedDeclarations: true, module: ts.ModuleKind.ESNext },
  reportDiagnostics: true,
});
if (declaration.diagnostics !== undefined && declaration.diagnostics.length !== 0) {
  throw new Error(
    declaration.diagnostics
      .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n'))
      .join('\n'),
  );
}
await writeFile(join(dist, 'generate.d.ts'), declaration.outputText);
