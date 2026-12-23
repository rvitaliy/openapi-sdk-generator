import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { generateClient } from '../../src/index.ts';

async function workspace(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'openapi-parameter-guards-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, 'openapi.json');
  const output = join(directory, 'client');
  const record = { $ref: '#/components/schemas/Record' };
  const page = { in: 'query', name: 'page', schema: { type: 'integer', minimum: 1, maximum: 100 } };
  const responses = { 204: { description: 'Done' } };
  const entry = (operationId: string) => ({
    parameters: [
      {
        in: 'path',
        name: 'id',
        required: true,
        schema: { type: 'string', minLength: 1, maxLength: 200 },
      },
      { ...page, schema: { type: 'integer', maximum: 50 } },
    ],
    post: {
      operationId,
      parameters: [
        { $ref: '#/components/parameters/Key' },
        page,
        { in: 'query', name: 'kind', required: true, schema: { type: 'string', enum: ['a', 'b'] } },
        { in: 'query', name: 'filter', schema: record },
      ],
      requestBody: { required: true, content: { 'application/json': { schema: record } } },
      responses,
    },
  });
  await writeFile(
    input,
    JSON.stringify({
      openapi: '3.2.1',
      paths: {
        '/save/{id}': entry('save'),
        '/copy/{id}': entry('copy'),
        '/raw/{id}': entry('other'),
        '/optional': { get: { operationId: 'optional', parameters: [page], responses } },
        '/none': { get: { operationId: 'none', responses } },
      },
      components: {
        parameters: {
          Key: {
            in: 'header',
            name: 'Idempotency-Key',
            required: true,
            schema: { type: 'string', pattern: '^[!-~]{1,128}$' },
          },
        },
        schemas: {
          Record: {
            type: 'object',
            additionalProperties: false,
            required: ['generated', 'secret'],
            properties: {
              generated: { type: 'string', readOnly: true },
              secret: { type: 'string', writeOnly: true },
            },
          },
        },
      },
    }),
  );
  return { directory, input, output };
}

type Guard = (value: unknown) => boolean;

void test('guards projected parameter groups only for selected operations and leaves Raw unchanged', async (context) => {
  const { input, output } = await workspace(context);
  const options = {
    input,
    output,
    parameterGuards: ['save', 'copy', 'optional', 'save'],
    requestBodyGuards: ['save'],
  };
  await generateClient(options);
  const operation = (name: string) => join(output, 'operations', name);
  const save: { isSavePath: Guard; isSaveQuery: Guard; isSaveHeaders: Guard; isSaveBody: Guard } =
    await import(pathToFileURL(operation('save.js')).href);
  assert.equal(save.isSavePath({ id: '𐐀'.repeat(200) }), true);
  for (const id of ['', '𐐀'.repeat(201), 1, null, undefined])
    assert.equal(save.isSavePath({ id }), false);
  assert.equal(save.isSavePath(Object.create({ id: 'value' })), false);
  assert.equal(save.isSaveQuery(Object.create({ kind: 'a' })), false);
  assert.equal(save.isSaveHeaders(Object.create({ 'Idempotency-Key': 'key' })), false);
  assert.equal(
    save.isSaveHeaders(Object.defineProperty({}, 'Idempotency-Key', { value: 'key' })),
    false,
  );
  assert.equal(save.isSaveQuery({ kind: 'a', page: 100 }), true);
  assert.equal(save.isSaveQuery({ kind: 'b', page: 1, filter: { secret: 's' } }), true);
  for (const query of [
    {},
    { kind: 'c' },
    { kind: 'a', extra: false },
    { kind: 'a', filter: { generated: 'g', secret: 's' } },
    ...[0, 101, 2.5, '2', null].map((page) => ({ kind: 'a', page })),
  ])
    assert.equal(save.isSaveQuery(query), false);
  assert.equal(save.isSaveBody({ secret: 's' }), true);
  assert.equal(save.isSaveHeaders({ 'Idempotency-Key': 'x'.repeat(128) }), true);
  for (const headers of [{}, { 'Idempotency-Key': 'x'.repeat(129) }, { 'Idempotency-Key': 'a b' }])
    assert.equal(save.isSaveHeaders(headers), false);

  const optional: { isOptionalQuery: Guard } = await import(
    pathToFileURL(operation('optional.js')).href
  );
  assert.equal(optional.isOptionalQuery({}), true);
  assert.equal(optional.isOptionalQuery(undefined), false);
  assert.equal(Object.hasOwn(optional, 'isOptionalHeaders'), false);
  assert.equal(Object.hasOwn(optional, 'isOptionalPath'), false);
  const source = await readFile(operation('save.ts'), 'utf8');
  const copy = await readFile(operation('copy.ts'), 'utf8');
  for (const group of ['Path', 'Query', 'Headers']) {
    const validator = new RegExp(group + ' = .*?(_validate_[a-f0-9]{64})', 'su');
    const name = validator.exec(source)?.[1];
    assert.ok(name !== undefined);
    assert.equal(validator.exec(copy)?.[1], name);
  }
  assert.doesNotMatch(await readFile(operation('other.ts'), 'utf8'), /validators|isOther/u);
  assert.doesNotMatch(await readFile(join(output, 'raw', 'save.ts'), 'utf8'), /validators|isSave/u);
  await generateClient({ ...options, check: true });
});

void test('rejects unknown and parameterless operations before publishing', async (context) => {
  const { directory, input, output } = await workspace(context);
  for (const id of ['missing', 'none']) {
    await assert.rejects(
      generateClient({ input, output, parameterGuards: [id] }),
      /Expected an operation with parameters/u,
    );
  }
  assert.deepEqual(await readdir(directory), ['openapi.json']);
});
