import { writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { readContract } from './core/contract.ts';
import { publishClient } from './core/output.ts';
import type { Integration } from './core/model.ts';
import { renderRust } from './rust/generate.ts';
import { writeClient } from './typescript/generate.ts';
import { buildSdkPackage } from './typescript/package-sdk.ts';

export type RustOperation = {
  readonly request?: string;
  readonly response?: string;
  readonly errorCodes?: string;
  readonly lookupOf?: string;
  readonly absentLookupOf?: string;
  readonly names?: Readonly<Record<string, string>>;
};

export type RustOptions = {
  readonly output?: string;
  readonly operations?: Readonly<Record<string, RustOperation>>;
  readonly transport?: 'reqwest' | 'portable' | 'ureq' | 'external';
  readonly validation?: 'shape' | 'strict';
  readonly headerSignatures?: Readonly<Record<string, string>>;
};

export type GenerateClientOptions = {
  readonly target?: 'typescript' | 'rust' | 'all' | undefined;
  readonly rust?: RustOptions | undefined;
  readonly input: string;
  readonly output: string;
  readonly check?: boolean | undefined;
  readonly sourceOnly?: boolean | undefined;
  readonly integrations?: readonly string[] | undefined;
  readonly schemaGuards?: readonly string[] | undefined;
  readonly parameterGuards?: readonly string[] | undefined;
  readonly requestBodyGuards?: readonly string[] | undefined;
  readonly discriminatedResponseProjectionOperations?: readonly string[] | undefined;
  readonly packageName?: string | undefined;
};

function outputsOverlap(a: string, b: string): boolean {
  const within = (path: string) => path !== '..' && !path.startsWith('..' + sep);
  return within(relative(a, b)) || within(relative(b, a));
}

export async function generateClient({
  target = 'typescript',
  rust,
  input,
  output,
  check = false,
  sourceOnly = false,
  integrations = [],
  schemaGuards = [],
  requestBodyGuards = [],
  parameterGuards = [],
  discriminatedResponseProjectionOperations = [],
  packageName = 'generated-openapi-client',
}: GenerateClientOptions): Promise<number> {
  if (
    Array.isArray(integrations) === false ||
    integrations.some((name) => ['tanstack-query', 'msw'].includes(name) === false) === true
  )
    throw new Error('Supported integrations are tanstack-query and msw');
  if (!['typescript', 'rust', 'all'].includes(target))
    throw new Error('Expected target typescript, rust or all');
  if (target === 'typescript' && rust !== undefined)
    throw new Error('Rust options require target rust or all');
  if (
    target === 'rust' &&
    (sourceOnly ||
      integrations.length ||
      schemaGuards.length ||
      parameterGuards.length ||
      requestBodyGuards.length ||
      discriminatedResponseProjectionOperations.length ||
      packageName !== 'generated-openapi-client')
  )
    throw new Error('TypeScript options require target typescript or all');
  if (target !== 'all' && rust?.output !== undefined)
    throw new Error('A separate Rust output requires target all');
  const tsDir =
    target === 'all' && rust?.output === undefined ? join(output, 'typescript') : output;
  const rustDir = target === 'all' ? (rust?.output ?? join(output, 'rust')) : output;
  if (target === 'all' && outputsOverlap(tsDir, rustDir))
    throw new Error('Rust and TypeScript require separate, non-overlapping output directories');
  const enabled = [...new Set(integrations)]
    .filter((name): name is Integration => name === 'tanstack-query' || name === 'msw')
    .sort();
  // Combined generation still needs every TypeScript operation. An external
  // lookup can also depend on a route not emitted by this invocation.
  let selected: Set<string> | undefined;
  if (target === 'rust' && rust?.operations !== undefined) {
    selected = new Set(Object.keys(rust.operations));
    for (const { lookupOf, absentLookupOf } of Object.values(rust.operations)) {
      if (lookupOf !== undefined) selected.add(lookupOf);
      if (absentLookupOf !== undefined) selected.add(absentLookupOf);
    }
  }
  const { document, operations, schemas } = await readContract(input, selected);
  const discriminatedOperations = new Set(discriminatedResponseProjectionOperations);
  for (const id of discriminatedOperations) {
    if (operations.some((operation) => operation.id === id) === false)
      throw new Error(`Unknown operation for discriminated response projection: ${id}`);
  }
  const rustSource =
    target === 'typescript' ? undefined : renderRust(operations, rust ?? {}, schemas);
  if (target !== 'rust')
    await publishClient(tsDir, { check, sourceOnly }, async (staging) => {
      await writeClient(
        document,
        operations,
        schemas,
        schemaGuards,
        requestBodyGuards,
        parameterGuards,
        discriminatedOperations,
        staging,
      );
      if (enabled.length !== 0) {
        const { writeIntegrations } = await import('./typescript/integrations.ts');
        await writeIntegrations(staging, operations, enabled);
      }
      if (sourceOnly === false) await buildSdkPackage(staging, packageName, enabled);
    });
  if (rustSource !== undefined)
    await publishClient(rustDir, { check, sourceOnly: true }, (staging) =>
      writeFile(join(staging, 'mod.rs'), rustSource),
    );
  return target === 'rust' && rust?.operations !== undefined
    ? Object.keys(rust.operations).length
    : operations.length;
}
