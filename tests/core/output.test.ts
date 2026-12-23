import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test, type TestContext } from 'node:test';
import { build } from 'esbuild';
import { generateClient } from '../../src/index.ts';

const run = promisify(execFile);
const tool = fileURLToPath(new URL('../../src/cli/main.ts', import.meta.url));
const compiler = fileURLToPath(import.meta.resolve('typescript/bin/tsc'));
const schema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { $ref: '#/components/schemas/Id' },
    password: { type: 'string', writeOnly: true },
    value: { type: 'string' },
  },
  required: ['id', 'password', 'value'],
};
const operation = {
  operationId: 'saveItem',
  parameters: [{ name: 'X-Id', in: 'header', required: true, schema: { type: 'string' } }],
  requestBody: { required: true, content: { 'application/json': { schema } } },
  responses: {
    '201': {
      description: 'Created',
      content: { 'application/json': { schema: { $ref: '#/components/schemas/Item' } } },
    },
  },
};

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'openapi-sdk-consumer-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const input = join(root, 'api.json');
  const output = join(root, 'sdk');
  const document = {
    openapi: '3.1.1',
    info: { title: 'test', version: '1' },
    paths: { '/items': { post: structuredClone(operation) } },
    components: { schemas: { Id: { type: 'string', readOnly: true }, Item: schema } },
  };
  const write = () => writeFile(input, JSON.stringify(document));
  await write();
  const options = { input, output, packageName: 'fixture-sdk' };
  await generateClient(options);
  return { root, input, output, document, write, options };
}

void test('published ESM and declaration subpaths work in a separate Node and browser consumer', async (t) => {
  const { root, output } = await fixture(t);
  await writeFile(join(root, 'package.json'), '{"type":"module"}');
  const archive = join(root, 'sdk.tgz');
  await run('pnpm', ['pack', '--silent', '--out', archive], { cwd: output });
  const { stdout } = await run('tar', ['-tzf', archive]);
  const files = stdout.split('\n');
  assert.equal(files.includes('package/index.ts'), false);
  assert.ok(files.includes('package/index.d.ts'));
  await run('pnpm', ['add', '--offline', '--ignore-scripts', './sdk.tgz'], { cwd: root });
  const probe = join(root, 'probe.ts');
  await writeFile(
    probe,
    `
import type { Operations, RequestSchemas, Schemas } from 'fixture-sdk/types';
import { createClient } from 'fixture-sdk';
import { saveItem } from 'fixture-sdk/operations/saveItem';
import { saveItemRaw } from 'fixture-sdk/raw/saveItem';
const input: Operations['saveItem']['input'] = { body: { value:'x', password:'temporary' }, headers: { 'X-Id':'x' } };
const headers: Operations['saveItem']['requestHeaders'] = input.headers;
const body: Operations['saveItem']['responsesByStatus'][201] = { id:'id', value:'x' };
const request: RequestSchemas['Item'] = input.body;
const response: Schemas['Item'] = body;
// @ts-expect-error readOnly property in an inline request
const badRequest: typeof input.body = { ...input.body, id:'server' };
// @ts-expect-error writeOnly property in a referenced response
const badResponse: typeof body = { ...body, password:'secret' };
const client = createClient({baseUrl:'https://test.invalid', fetch: async () => Response.json(body, {status:201})});
if ((await saveItem(client,input)).kind !== 'http') throw Error('invalid typed response');
if ((await saveItemRaw(client,input)).bodyUsed) throw Error('raw response consumed');
void [headers, request, response, badRequest, badResponse];
`,
  );
  await run(
    process.execPath,
    [
      compiler,
      '--ignoreConfig',
      '--strict',
      '--exactOptionalPropertyTypes',
      '--noEmit',
      '--module',
      'nodenext',
      '--target',
      'es2022',
      '--lib',
      'es2024,dom,dom.iterable',
      probe,
    ],
    { cwd: root },
  );
  await run(process.execPath, [probe], { cwd: root });
  const result = await build({
    entryPoints: [probe],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    write: false,
    metafile: true,
  });
  assert.ok((result.outputFiles[0]?.contents.length ?? 0) > 0);
  assert.ok(Object.keys(result.metafile.inputs).every((path) => path.includes('/ajv/') === false));
});

// SDK-SCN-003
void test('regeneration checks drift, preserves unowned files and refuses conflicts before writing', async (t) => {
  const { root, input, output, document, write, options } = await fixture(t);
  const marker = join(output, '.openapi-client-files.json');
  const foreign = join(output, 'operations', 'notes.txt');
  await writeFile(foreign, 'consumer-owned');
  const timestamp = (await stat(marker)).mtimeMs;
  const cli = [
    '--input',
    input,
    '--output',
    output,
    '--package-name',
    options.packageName,
    '--check',
  ];
  await run(process.execPath, [tool, ...cli]);
  assert.equal((await stat(marker)).mtimeMs, timestamp);
  document.paths['/items'].post.operationId = 'replaceItem';
  await write();
  await assert.rejects(run(process.execPath, [tool, ...cli]), /outdated/);
  const target = join(output, 'raw', 'replaceItem.ts');
  await writeFile(target, 'locally owned');
  await assert.rejects(generateClient(options), /Output conflict/);
  assert.equal(await readFile(target, 'utf8'), 'locally owned');
  await rm(target);
  await generateClient(options);
  assert.equal(await readFile(foreign, 'utf8'), 'consumer-owned');
  for (const folder of ['raw', 'operations']) {
    const files = await readdir(join(output, folder));
    for (const ext of ['ts', 'js', 'd.ts']) {
      assert.equal(files.includes('saveItem.' + ext), false);
      assert.equal(files.includes('replaceItem.' + ext), true);
    }
  }
  await run(process.execPath, [tool, ...cli]);
  const linkTarget = join(root, 'outside.txt');
  await writeFile(linkTarget, 'preserved');
  await rm(target);
  await symlink(linkTarget, target);
  await assert.rejects(generateClient(options), /Unsafe output file/);
  assert.equal(await readFile(linkTarget, 'utf8'), 'preserved');
});

void test('workspace source is exhaustive, reproducible and contains no compiled SDK', async (t) => {
  const { root, input } = await fixture(t);
  const output = join(root, 'workspace-src');
  const options = { input, output, sourceOnly: true };
  await generateClient(options);
  await generateClient({ ...options, check: true });
  const names = await readdir(output);
  assert.ok(names.includes('index.ts'));
  assert.ok(names.includes('index.js') === false && names.includes('package.json') === false);
  const extra = join(output, 'operations', 'extra.ts');
  await writeFile(extra, '');
  await assert.rejects(
    generateClient({ ...options, check: true }),
    /Unexpected generated SDK entry/,
  );
  await rm(extra);
  await symlink(input, extra);
  await assert.rejects(
    generateClient({ ...options, check: true }),
    /Unexpected generated SDK entry/,
  );
});

void test('workspace regeneration removes an owned directory when its last file disappears', async (t) => {
  const { root, input, document } = await fixture(t);
  const output = join(root, 'workspace-src');
  const options = { input, output, sourceOnly: true };
  await generateClient(options);
  assert.ok((await readdir(join(output, 'validators'))).length !== 0);

  await writeFile(
    input,
    JSON.stringify({
      ...document,
      paths: {
        '/items': {
          get: {
            operationId: 'readItems',
            responses: { 204: { description: 'No content' } },
          },
        },
      },
    }),
  );
  await generateClient(options);

  assert.equal((await readdir(output)).includes('validators'), false);
  await generateClient({ ...options, check: true });
});
