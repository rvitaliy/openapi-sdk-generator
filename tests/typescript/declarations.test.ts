import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { publishClient } from '../../src/core/output.ts';
import { buildSdkPackage } from '../../src/typescript/package-sdk.ts';

// SDK-SCN-014
void test('declaration errors identify the module and leave the published SDK intact', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'sdk-declarations-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'sdk');
  const generate = (source: string) =>
    publishClient(output, { check: false, sourceOnly: false }, async (staging) => {
      await writeFile(join(staging, 'index.ts'), "export * from './operations/getStar.js';");
      await mkdir(join(staging, 'operations'));
      await writeFile(join(staging, 'operations', 'getStar.ts'), source);
      await buildSdkPackage(staging, 'stars');
    });

  await generate('export const name: string = "Vega";');
  const declaration = join(output, 'operations', 'getStar.d.ts');
  const original = await readFile(declaration, 'utf8');
  assert.match(original, /export declare const name: string/);
  await assert.rejects(
    generate('export const name = String("Vega");'),
    /Cannot emit declarations for operations[\\/]getStar\.ts: .*--isolatedDeclarations/u,
  );
  assert.equal(await readFile(declaration, 'utf8'), original);
  assert.deepEqual(await readdir(directory), ['sdk']);
});
