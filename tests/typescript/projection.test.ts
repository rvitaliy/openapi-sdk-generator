import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { generateClient } from '../../src/index.ts';
import type { Schema, SchemaComponents } from '../../src/core/model.ts';
import type {
  CallOptions,
  Client,
  createClient as createSdkClient,
  HttpResponse,
  InvalidResponse,
  OperationInput,
} from '../../src/typescript/runtime.ts';

type Save = (
  client: Client,
  input: OperationInput,
  options?: CallOptions,
) => Promise<HttpResponse | InvalidResponse>;

const run = promisify(execFile);
const compiler = fileURLToPath(import.meta.resolve('typescript/bin/tsc'));
const string = { type: 'string' } as const;
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: Schema) => ({ 'application/json': { schema } });

function saveOperation(operationId: string, schema: Schema) {
  return {
    operationId,
    requestBody: { required: true, content: json(schema) },
    responses: { 201: { description: 'Saved', content: json(schema) } },
  };
}

async function fixture(t: TestContext, paths: Record<string, unknown>, schemas: SchemaComponents) {
  const root = await mkdtemp(join(tmpdir(), 'openapi-directional-projection-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const input = join(root, 'contract.json');
  const output = join(root, 'sdk');
  await writeFile(
    input,
    JSON.stringify({
      openapi: '3.1.1',
      info: { title: 'Projection fixture', version: '1' },
      paths,
      components: { schemas },
    }),
  );
  return { root, input, output };
}

void test('projects required properties across allOf and refs in both SDK directions', async (t) => {
  const properties: SchemaComponents = {
    id: { ...string, readOnly: true },
    secret: { ...string, writeOnly: true },
    value: string,
    nested: {
      type: 'object',
      properties: { id: string, secret: string },
      required: ['id', 'secret'],
    },
    next: ref('Combined'),
  };
  const required = ['id', 'secret', 'value', 'nested'];
  const schemas: SchemaComponents = {
    Fields: { type: 'object', properties },
    RequiredFields: { type: 'object', required },
    Combined: { allOf: [ref('Fields'), ref('RequiredFields')] },
    NonEmpty: { type: 'array', items: string, minItems: 1 },
    Days: { type: 'array', items: string, minItems: 5, maxItems: 5 },
    Large: { type: 'array', items: string, minItems: 33, maxItems: 33 },
    Range: { type: 'array', items: string, minItems: 1, maxItems: 3 },
    Tuple: { type: 'array', prefixItems: [string, { type: 'integer' }], items: false, minItems: 2 },
    Individual: {
      type: 'object',
      properties: { kind: { const: 'INDIVIDUAL' }, tags: ref('NonEmpty') },
      required: ['kind', 'tags'],
      additionalProperties: false,
    },
    Group: {
      type: 'object',
      properties: { kind: { const: 'GROUP' }, pair: ref('Tuple') },
      required: ['kind', 'pair'],
      additionalProperties: false,
    },
    Participation: { anyOf: [ref('Individual'), ref('Group')] },
    Envelope: {
      type: 'object',
      properties: { participation: ref('Participation') },
      required: ['participation'],
      additionalProperties: false,
    },
  };
  const { root, input, output } = await fixture(
    t,
    {
      '/all': { post: saveOperation('saveAll', ref('Combined')) },
      '/sibling': { post: saveOperation('saveSibling', { ...ref('Fields'), required }) },
      '/local': { post: saveOperation('saveLocal', { ...ref('RequiredFields'), properties }) },
      '/envelope': { post: saveOperation('saveEnvelope', ref('Envelope')) },
    },
    schemas,
  );
  assert.equal(await generateClient({ input, output }), 4);

  const probe = join(root, 'probe.mts');
  await writeFile(
    probe,
    `
import type { Operations, RequestSchemas, Schemas } from './sdk/types.js';
type Input<Operation extends keyof Operations> = Operations[Operation]['input'];
const nested = { id: 'nested', secret: 'also nested' };
const request = { value: 'sample', secret: 'sent', nested };
const response = { value: 'sample', id: 'received', nested };
const all: Input<'saveAll'> = { body: { ...request, next: request } };
const sibling: Input<'saveSibling'> = { body: request };
const local: Input<'saveLocal'> = { body: request };
const resultAll: Operations['saveAll']['responsesByStatus'][201] = { ...response, next: response };
const resultSibling: Operations['saveSibling']['responsesByStatus'][201] = response;
const resultLocal: Operations['saveLocal']['responsesByStatus'][201] = response;
const original: RequestSchemas['RequiredFields'] = { ...request, id: 'still required' };
// @ts-expect-error a component's standalone required contract is preserved
const invalidOriginal: typeof original = request;
// @ts-expect-error readOnly is excluded across the allOf components
const invalidAll: typeof all = { body: { ...request, id: 'forbidden' } };
// @ts-expect-error readOnly is excluded when required is a ref sibling
const invalidSibling: typeof sibling = { body: { ...request, id: 'forbidden' } };
// @ts-expect-error readOnly is excluded when required comes from a ref
const invalidLocal: typeof local = { body: { ...request, id: 'forbidden' } };
// @ts-expect-error writeOnly is still required on the request
const missingRequestSecret: typeof local = { body: { value: 'sample', nested } };
// @ts-expect-error writeOnly is excluded from responses
const invalidResult: typeof resultAll = { ...response, secret: 'forbidden' };
// @ts-expect-error nested constraints apply to a different object instance
const invalidNested: typeof resultLocal = { ...response, nested: { id: 'still needs secret' } };
const values = ['first', 'second'] as const;
const days: Schemas['Days'] = ['a', 'b', 'c', 'd', 'e'];
const length: 5 = days.length;
// @ts-expect-error Homogeneous tuples are readonly.
days[0] = 'changed';
// @ts-expect-error Request and response tuples enforce the same exact length.
const few: RequestSchemas['Days'] = ['a', 'b', 'c', 'd'];
// @ts-expect-error A sixth day is outside the contract.
const many: Schemas['Days'] = [...days, 'f'];
const ranged: RequestSchemas['Range'] = values;
const large: Schemas['Large'] = Array<string>(33).fill('a');
void [length, few, many, ranged, large];
const individual: Schemas['Envelope'] = { participation: { kind: 'INDIVIDUAL', tags: values } };
const group: RequestSchemas['Envelope'] = { participation: { kind: 'GROUP', pair: ['count', 2] } };
// @ts-expect-error Tuple prefix positions covered by the minimum length are required.
const shortTuple: RequestSchemas['Tuple'] = ['count'];
const mixed = { kind: 'GROUP', pair: ['count', 2], tags: values } as const;
// @ts-expect-error A reference to a closed union forbids sibling fields even through a variable.
const wrongVariant: Schemas['Envelope'] = { participation: mixed };
// @ts-expect-error The tuple projected through an input schema remains readonly.
group.participation.pair[0] = 'changed';
// @ts-expect-error Nested readonly arrays cannot be mutated through the SDK type.
individual.participation.tags.push('changed');
void [shortTuple, wrongVariant];
void [resultSibling, invalidOriginal, invalidAll, invalidSibling, invalidLocal, missingRequestSecret, invalidResult, invalidNested];
`,
  );
  await run(
    process.execPath,
    [
      compiler,
      '--ignoreConfig',
      '--noEmit',
      '--strict',
      '--exactOptionalPropertyTypes',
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

  const {
    createClient,
    saveAll,
    saveSibling,
    saveLocal,
    saveEnvelope,
  }: {
    createClient: typeof createSdkClient;
    saveAll: Save;
    saveSibling: Save;
    saveLocal: Save;
    saveEnvelope: Save;
  } = await import(pathToFileURL(join(output, 'index.js')).href);
  const nested = { id: 'nested ID', secret: 'nested secret' };
  const request = { secret: 'sent', value: 'sample', nested };
  const response = { id: 'generated', value: 'sample', nested };
  const clientFor = (data: unknown) =>
    createClient({
      baseUrl: 'https://fixture.invalid',
      fetch: async () => Response.json(data, { status: 201 }),
    });
  for (const save of [saveAll, saveSibling, saveLocal]) {
    assert.equal(
      (await save(clientFor({ ...response, next: response }), { body: request })).kind,
      'http',
    );
    for (const invalid of [
      { ...response, secret: 'forbidden' },
      { value: 'sample', nested },
      { ...response, nested: { id: 'missing nested secret' } },
    ]) {
      const result = await save(clientFor(invalid), { body: request });
      assert.ok(result.kind === 'invalid-response');
      assert.equal(result.reason, 'schema');
    }
  }
  const validEnvelope = { participation: { kind: 'INDIVIDUAL', tags: ['first'] } };
  const emptyTags = { participation: { kind: 'INDIVIDUAL', tags: [] } };
  assert.equal(
    (await saveEnvelope(clientFor(validEnvelope), { body: validEnvelope })).kind,
    'http',
  );
  const invalidEnvelope = await saveEnvelope(clientFor(emptyTags), { body: validEnvelope });
  assert.ok(invalidEnvelope.kind === 'invalid-response');
  assert.equal(invalidEnvelope.reason, 'schema');
});

void test('rejects a conditional projection that conflicts with required outside the branch', async (t) => {
  const schema: Schema = {
    type: 'object',
    required: ['secret'],
    anyOf: [
      { properties: { secret: { ...string, writeOnly: true } } },
      { properties: { secret: string } },
    ],
  };
  const options = await fixture(
    t,
    { '/conditional': { post: saveOperation('saveConditional', schema) } },
    {},
  );
  await assert.rejects(
    generateClient(options),
    /conditional writeOnly.*#\/paths\/~1conditional\/post\/responses\/201\/content\/application~1json\/schema\/anyOf\/0.*operationId: saveConditional/u,
  );
});

void test('renders primitive enum and const values directly in request and response types', async (t) => {
  const properties: SchemaComponents = {
    status: { type: 'string', enum: ['A', 'B'] },
    enabled: { type: 'boolean', const: false },
    count: { type: 'integer', enum: [0, 0.5, '2'] },
    ratio: { type: 'number', const: 0.5 },
    nullable: { type: ['string', 'null'], enum: ['', null, false] },
    incompatible: { type: 'string', const: null },
    matchingConst: { type: 'string', const: 'A', enum: ['A', 'B'] },
    conflictingConst: { type: 'string', const: 'C', enum: ['A', 'B'] },
    composed: { type: 'string', enum: ['A', 'B'], allOf: [false] },
    array: { type: 'array', const: ['A'], items: false, minItems: 1 },
  };
  const schema: Schema = {
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
  const { input, output } = await fixture(
    t,
    { '/literals': { post: saveOperation('saveLiterals', schema) } },
    {},
  );
  assert.equal(await generateClient({ input, output }), 1);

  for (const directory of ['raw', 'operations']) {
    const operation = await readFile(join(output, directory, 'saveLiterals.ts'), 'utf8');
    assert.match(operation, /"status":\s*\(?"A"\s*\|\s*"B"\)?;/u, directory);
    assert.match(operation, /"enabled":\s*false;/u, directory);
    assert.match(operation, /"count":\s*0;/u, directory);
    assert.match(operation, /"ratio":\s*0\.5;/u, directory);
    assert.match(operation, /"nullable":\s*\(?""\s*\|\s*null\)?;/u, directory);
    assert.match(operation, /"incompatible":\s*never;/u, directory);
    assert.match(operation, /"matchingConst":\s*"A";/u, directory);
    assert.match(operation, /"conflictingConst":\s*never;/u, directory);
    assert.match(operation, /"composed":\s*never;/u, directory);
    assert.match(operation, /"array":\s*never;/u, directory);
  }
});
