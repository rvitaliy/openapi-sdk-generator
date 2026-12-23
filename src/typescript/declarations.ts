import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { API, ModuleKind, ScriptTarget } from 'typescript/sync';

export async function writeDeclarations(
  directory: string,
  files: readonly string[],
  outputPath: (fileName: string) => string,
) {
  using api = new API();
  for (const fileName of files) {
    const source = await readFile(join(directory, fileName), 'utf8');
    const { diagnostics, outputText } = api.transpileDeclaration(source, {
      fileName,
      compilerOptions: {
        target: ScriptTarget.ES2022,
        module: ModuleKind.ESNext,
        isolatedDeclarations: true,
      },
      reportDiagnostics: true,
    });
    if (diagnostics !== undefined && diagnostics.length !== 0) {
      const messages = diagnostics.map(({ text }) => text).join('\n');
      throw new Error(`Cannot emit declarations for ${fileName}: ${messages}`);
    }
    await writeFile(outputPath(fileName), outputText);
  }
}
