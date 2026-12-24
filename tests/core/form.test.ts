import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { generateClient } from '../../src/index.ts';

const form = 'application/x-www-form-urlencoded';
const field = { $ref: '#/components/schemas/Code' };
const record = {
  type: 'object',
  properties: { code: field, kind: { enum: ['a', 'b'] } },
  additionalProperties: false,
  required: ['code'],
};
const media = { schema: { $ref: '#/components/schemas/Fields' } };
const body = { required: true, content: { [form]: media } };

// SDK-SCN-033, SDK-SCN-035
void test('check form contracts before replacing either generated target', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'openapi-form-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = {
    input: join(root, 'input.json'),
    output: join(root, 'sdk'),
    target: 'all',
    sourceOnly: true,
    rust: { transport: 'ureq' },
  } as const;
  const write = (schema: object = record, request: object = body, method = 'post') =>
    writeFile(
      options.input,
      JSON.stringify({
        openapi: '3.2.1',
        paths: {
          '/submit': {
            [method]: {
              operationId: 'submitForm',
              requestBody: { $ref: '#/components/requestBodies/Submission' },
              responses: { '204': { description: 'Accepted' } },
            },
          },
        },
        components: {
          requestBodies: { Submission: request },
          schemas: { Fields: schema, Code: { type: 'string', minLength: 1 } },
        },
      }),
    );

  await write();
  assert.equal(await generateClient(options), 1);
  await assert.rejects(
    generateClient({
      ...options,
      rust: { transport: 'external', operations: { submitForm: {} } },
    }),
    /external Rust transport.*application~1x-www-form-urlencoded.*submitForm/u,
  );

  for (const invalid of [
    { ...record, additionalProperties: true },
    { ...record, required: ['missing'] },
    { ...record, properties: {}, required: [] },
    { ...record, allOf: [{ type: 'object' }] },
    ...[
      record,
      { type: 'array', items: field },
      { type: 'number' },
      { type: ['string', 'null'] },
      { const: 1 },
      { enum: ['a', null] },
      { oneOf: [field, { type: 'null' }] },
      true,
    ].map((code) => ({ ...record, properties: { code } })),
  ]) {
    await write(invalid);
    await assert.rejects(generateClient(options), /form.*components\/schemas\/Fields.*submitForm/u);
  }
  for (const content of [
    { [form]: media, 'application/json': media },
    { 'multipart/form-data': media },
    { [form]: { ...media, encoding: { code: { allowReserved: true } } } },
  ]) {
    await write(record, { ...body, content });
    await assert.rejects(generateClient(options), /Unsupported.*Submission\/content.*submitForm/u);
  }
  await write(record, { ...body, required: false });
  await assert.rejects(generateClient(options), /required POST.*submitForm/u);
  await write(record, body, 'put');
  await assert.rejects(generateClient(options), /required POST.*submitForm/u);

  // SDK-SCN-041
  for (const bounds of [
    { minProperties: 3, maxProperties: 4 },
    { minProperties: 2, maxProperties: 1 },
    { maxProperties: 0 },
    { minProperties: 2, properties: { code: field, id: { type: 'string', readOnly: true } } },
  ]) {
    await write({ ...record, ...bounds });
    const error = /form field counts.*Fields.*submitForm/u;
    await assert.rejects(generateClient({ input: options.input, output: join(root, 'ts') }), error);
    await assert.rejects(generateClient(options), error);
  }

  for (const bounds of [{ minProperties: -1 }, { maxProperties: 1.5 }]) {
    await write({ ...record, ...bounds });
    await assert.rejects(generateClient(options), /Invalid JSON Schema.*Fields.*submitForm/u);
  }

  // SDK-SCN-037
  for (const properties of [
    { code: field, ['bad\ud800']: field },
    { code: { const: '\udc00' } },
    { code: { enum: ['a', '\ud800'] } },
  ]) {
    await write({ ...record, properties });
    await assert.rejects(generateClient(options), /Invalid Unicode in form.*submitForm/u);
  }

  await write({
    ...record,
    properties: { code: field, kind: { type: 'string', minLength: 2, maxLength: 1 } },
  });
  await assert.rejects(
    generateClient(options),
    /Unsatisfiable Rust form field kind.*application~1x-www-form-urlencoded.*submitForm/u,
  );

  await write();
  assert.equal(await generateClient({ ...options, check: true }), 1);
  await write({ ...record, minProperties: 2, maxProperties: 3 });
  assert.equal(await generateClient(options), 1);
});
