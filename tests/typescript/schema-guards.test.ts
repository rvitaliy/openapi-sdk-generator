import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { generateClient } from '../../src/index.ts';

const schema = {
  type: 'object',
  properties: { kind: { type: 'string', const: 'shared-guard-sentinel' } },
  required: ['kind'],
  additionalProperties: false,
};

async function workspace(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'openapi-schema-guards-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, 'openapi.json');
  const output = join(directory, 'client');
  await writeFile(
    input,
    JSON.stringify({
      openapi: '3.1.0',
      info: { title: 'Guard fixture', version: '1' },
      paths: {
        '/items': {
          get: {
            operationId: 'readItems',
            responses: {
              200: {
                description: 'Existing operation reuses the guarded schema',
                content: { 'application/json': { schema } },
              },
            },
          },
        },
      },
      components: { schemas: { 'Shared.Item': schema, 'Shared-Item': schema, '123Item': schema } },
    }),
  );
  return { directory, input, output };
}

void test('emits guards only on explicit selection and shares the compiled operation schema', async (context) => {
  const { input, output } = await workspace(context);
  await generateClient({ input, output });
  const metadata = async () =>
    JSON.parse(await readFile(join(output, 'package.json'), 'utf8')) as {
      exports: Record<string, unknown>;
    };
  assert.equal(Object.hasOwn((await metadata()).exports, './guards'), false);
  assert.equal((await readdir(output)).includes('guards.ts'), false);

  const schemaGuards = ['Shared.Item', 'Shared.Item'];
  await generateClient({ input, output, schemaGuards });
  await generateClient({ input, output, schemaGuards, check: true });
  assert.deepEqual((await metadata()).exports['./guards'], {
    types: './guards.d.ts',
    import: './guards.js',
  });
  const guards: { isSharedItem: (value: unknown) => boolean } = await import(
    pathToFileURL(join(output, 'guards.js')).href
  );
  assert.deepEqual(Object.keys(guards), ['isSharedItem']);
  assert.equal(guards.isSharedItem({ kind: 'shared-guard-sentinel' }), true);
  assert.equal(guards.isSharedItem({ kind: 'other' }), false);
  assert.equal(guards.isSharedItem({ kind: 'shared-guard-sentinel', added: true }), false);

  const { outputFiles } = await build({
    stdin: {
      contents:
        "export { isSharedItem } from './guards.js'; export { decodeReadItemsResponse } from './operations/readItems.js';",
      resolveDir: output,
    },
    bundle: true,
    platform: 'browser',
    format: 'esm',
    minify: true,
    write: false,
  });
  const guardSource = await readFile(join(output, 'guards.ts'), 'utf8');
  const operationSource = await readFile(join(output, 'operations', 'readItems.ts'), 'utf8');
  const validator = guardSource.match(/\.\/validators\/(_validate_[a-f0-9]{64})\.mjs/u)?.[1];
  assert.ok(validator !== undefined);
  assert.ok(operationSource.includes(`validate: ${validator}`));
  const bundled = outputFiles[0];
  assert.ok(bundled !== undefined);
  assert.match(bundled.text, /shared-guard-sentinel/u);
  assert.doesNotMatch(bundled.text, /new Function/u);

  await generateClient({ input, output });
  assert.equal(Object.hasOwn((await metadata()).exports, './guards'), false);
  assert.equal((await readdir(output)).includes('guards.ts'), false);
});

void test('rejects unknown and colliding schema-guard selections before publishing', async (context) => {
  const { directory, input, output } = await workspace(context);
  await assert.rejects(
    generateClient({ input, output, schemaGuards: ['Missing'] }),
    /Unknown schema guard component/u,
  );
  await assert.rejects(
    generateClient({ input, output, schemaGuards: ['Shared.Item', 'Shared-Item'] }),
    /Ambiguous or unsupported schema guard name/u,
  );
  await assert.rejects(
    generateClient({ input, output, schemaGuards: ['123Item'] }),
    /Ambiguous or unsupported schema guard name/u,
  );
  assert.deepEqual(await readdir(directory), ['openapi.json']);
});

void test('request guards are selective, share request validators and resolve references in the request direction', async (context) => {
  const { input, output } = await workspace(context);
  const component = { $ref: '#/components/schemas/Record' };
  const entry = (operationId: string) => ({
    post: {
      operationId,
      requestBody: { required: true, content: { 'application/json': { schema: component } } },
      responses: {
        200: { description: 'Read', content: { 'application/json': { schema: component } } },
      },
    },
  });
  await writeFile(
    input,
    JSON.stringify({
      openapi: '3.2.1',
      paths: { '/save': entry('save'), '/copy': entry('copy'), '/raw': entry('other') },
      components: {
        schemas: {
          Record: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'secret', 'items'],
            properties: {
              id: { type: 'string', readOnly: true },
              secret: { type: 'string', writeOnly: true },
              items: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'string' } },
            },
          },
        },
      },
    }),
  );
  const options = { input, output, requestBodyGuards: ['save', 'copy', 'save'] };
  await generateClient({ input, output });
  const validators = join(output, 'validators');
  const initial = await Promise.all(
    (await readdir(validators)).map(
      async (file) => [file, await readFile(join(validators, file), 'utf8')] as const,
    ),
  );
  await generateClient(options);
  for (const [file, contents] of initial)
    assert.equal(await readFile(join(validators, file), 'utf8'), contents);
  const operation = (name: string) => join(output, 'operations', name);
  const { isSaveBody }: { isSaveBody: (body: unknown) => boolean } = await import(
    pathToFileURL(operation('save.js')).href
  );
  assert.equal(isSaveBody({ secret: 's', items: ['a'] }), true);
  assert.equal(isSaveBody({ id: 'i', secret: 's', items: ['a'] }), false);
  assert.equal(isSaveBody({ id: 'i', items: ['a'] }), false);
  assert.equal(isSaveBody({ secret: 's', items: [] }), false);
  assert.equal(isSaveBody({ secret: 's', items: ['a', 'b', 'c'] }), false);
  const validator = (source: string) =>
    /Body = .*?(_validate_[a-f0-9]{64})\(value\)/u.exec(source)?.[1];
  const save = await readFile(operation('save.ts'), 'utf8');
  assert.notEqual(validator(save), undefined);
  assert.equal(validator(save), validator(await readFile(operation('copy.ts'), 'utf8')));
  assert.equal(validator(await readFile(operation('other.ts'), 'utf8')), undefined);
  assert.doesNotMatch(
    await readFile(join(output, 'raw', 'save.ts'), 'utf8'),
    /validators|isSaveBody/u,
  );
  await assert.rejects(
    generateClient({ ...options, requestBodyGuards: ['missing'] }),
    /Expected an operation with a request body: missing/u,
  );
  await generateClient({ ...options, check: true });
});
