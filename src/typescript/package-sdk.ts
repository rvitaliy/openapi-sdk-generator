import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';
import ts from 'typescript';

const entry = (path: string) => ({ types: `./${path}.d.ts`, import: `./${path}.js` });

type PackageMetadata = {
  name: string;
  version: string;
  private: boolean;
  type: 'module';
  sideEffects: boolean;
  exports: Record<string, ReturnType<typeof entry>>;
  files: string[];
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional: true }>;
};

export async function buildSdkPackage(
  directory: string,
  name: string,
  integrations: readonly string[] = [],
) {
  if (
    /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u.test(name) === false ||
    name.length > 214
  )
    throw new Error(`Invalid generated package name: ${name}`);
  const files = (await readdir(directory, { recursive: true }))
    .filter((file) => file.endsWith('.ts') === true && file.endsWith('.d.ts') === false)
    .sort();
  for (const file of files) {
    const source = await readFile(join(directory, file), 'utf8');
    const result = ts.transpileDeclaration(source, {
      fileName: file,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        isolatedDeclarations: true,
      },
      reportDiagnostics: true,
    });
    if (result.diagnostics !== undefined && result.diagnostics.length !== 0) {
      const messages = result.diagnostics.map(({ messageText }) =>
        ts.flattenDiagnosticMessageText(messageText, '\n'),
      );
      throw new Error(`Cannot emit declarations for ${file}: ${messages.join('\n')}`);
    }
    await writeFile(join(directory, file.slice(0, -3) + '.d.ts'), result.outputText);
  }
  await build({
    absWorkingDir: directory,
    entryPoints: files,
    outdir: directory,
    outbase: '.',
    bundle: false,
    format: 'esm',
    target: 'es2022',
    platform: 'neutral',
    logLevel: 'silent',
  });
  const metadata: PackageMetadata = {
    name,
    version: '0.0.0',
    private: true,
    type: 'module',
    sideEffects: false,
    exports: {
      '.': entry('index'),
      './types': entry('types'),
      ...(files.includes('guards.ts') === true ? { './guards': entry('guards') } : {}),
      './schemas': entry('schemas'),
      './operations': entry('operations'),
      './runtime': entry('runtime'),
      './operations/*': entry('operations/*'),
      './projections/*': entry('projections/*'),
      './raw': entry('raw/index'),
      './raw/*': entry('raw/*'),
    },
    files: ['**/*.js', '**/*.mjs', '**/*.d.ts', '**/*.d.mts'],
  };
  const peers: Readonly<Record<string, readonly [string, string]>> = {
    'tanstack-query': ['@tanstack/react-query', '^5.108.9'],
    msw: ['msw', '^3.0.13'],
  };
  for (const integration of integrations) {
    metadata.exports[`./${integration}/*`] = entry(`${integration}/*`);
    const dependency = peers[integration];
    if (dependency === undefined) throw new Error(`Unknown optional integration: ${integration}`);
    const [library, version] = dependency;
    (metadata.peerDependencies ??= {})[library] = version;
    (metadata.peerDependenciesMeta ??= {})[library] = { optional: true };
  }
  await writeFile(join(directory, 'package.json'), JSON.stringify(metadata, null, 2) + '\n');
}
