import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { generateClient } from '../../src/index.ts';
import type { projectResponseInput as projectInput } from '../../src/typescript/projection-runtime.ts';
import type { HttpResponse, InvalidResponse, ResponseInput } from '../../src/typescript/runtime.ts';

type Decode = (input: ResponseInput) => HttpResponse | InvalidResponse;
const json = 'application/json';
const vendor = 'application/vnd.fixture+json';
const branch = (kind: string | readonly string[], field: string) => ({
  type: 'object',
  additionalProperties: false,
  required: ['kind', field],
  properties: {
    kind:
      typeof kind === 'string'
        ? { const: kind }
        : { anyOf: kind.map((value) => ({ const: value })) },
    [field]: { type: 'integer', minimum: 1 },
  },
});

void test('projects closed recursive, nullable and discriminated JSON shapes before strict decoding', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'openapi-response-projection-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, 'openapi.json');
  const output = join(directory, 'client');
  const tree = { $ref: '#/components/schemas/Tree' };
  const leftBranch = { $ref: '#/components/schemas/LeftBranch' };
  const rightBranch = { $ref: '#/components/schemas/RightBranch' };
  const detail = (field: string) => ({
    type: 'object',
    additionalProperties: false,
    required: ['name'],
    properties: { name: { type: 'string' }, [field]: { type: 'string' } },
  });
  const detailedBranch = (kind: string, field: string, component: string) => {
    const shape = branch(kind, field);
    const child = { $ref: `#/components/schemas/${component}` };
    return {
      ...shape,
      properties: {
        ...shape.properties,
        detail: child,
        parts: { type: 'array', items: child },
        common: { $ref: '#/components/schemas/CommonDetail' },
        [`${field}Only`]: child,
      },
    };
  };
  const content = (schema: object, mediaType = json) => ({
    description: 'Fixture response',
    content: { [mediaType]: { schema } },
  });
  await writeFile(
    input,
    JSON.stringify({
      openapi: '3.1.0',
      info: { title: 'Projection fixture', version: '1' },
      paths: {
        '/tree': {
          get: {
            operationId: 'readTree',
            responses: {
              200: content(tree),
              201: content({ oneOf: [leftBranch, rightBranch] }),
              202: content({ anyOf: [branch('same', 'left'), branch(['same', 'other'], 'right')] }),
              203: content(leftBranch),
              '2XX': content(branch('range', 'count'), vendor),
              default: content(branch('default', 'total')),
            },
          },
        },
        '/tree-default': {
          get: { operationId: 'readTreeDefault', responses: { 200: content(tree) } },
        },
      },
      components: {
        schemas: {
          CommonDetail: detail('commonLabel'),
          LeftBranch: detailedBranch('first', 'left', 'LeftDetail'),
          LeftDetail: detail('leftLabel'),
          RightBranch: detailedBranch('__proto__', 'right', 'RightDetail'),
          RightDetail: detail('rightLabel'),
          Tree: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'children'],
            properties: {
              name: { type: 'string', minLength: 1 },
              children: { type: 'array', maxItems: 2, items: { anyOf: [tree, { type: 'null' }] } },
              variants: {
                type: 'array',
                maxItems: 2,
                items: {
                  anyOf: [{ $ref: '#/components/schemas/Variant' }, { type: 'null' }],
                },
              },
            },
          },
          Variant: { anyOf: [branch(['first', 'third'], 'left'), branch('second', 'right')] },
        },
      },
    }),
  );
  await assert.rejects(
    generateClient({
      input,
      output,
      discriminatedResponseProjectionOperations: ['readMissingTree'],
    }),
    /Unknown operation for discriminated response projection: readMissingTree/u,
  );
  assert.deepEqual(await readdir(directory), ['openapi.json']);
  await generateClient({ input, output, discriminatedResponseProjectionOperations: ['readTree'] });
  const { projectReadTreeResponse }: { projectReadTreeResponse: Decode } = await import(
    pathToFileURL(join(output, 'projections', 'readTree.js')).href
  );
  const { projectReadTreeDefaultResponse }: { projectReadTreeDefaultResponse: Decode } =
    await import(pathToFileURL(join(output, 'projections', 'readTreeDefault.js')).href);
  const { decodeReadTreeResponse }: { decodeReadTreeResponse: Decode } = await import(
    pathToFileURL(join(output, 'operations', 'readTree.js')).href
  );
  const { projectResponseInput }: { projectResponseInput: typeof projectInput } = await import(
    pathToFileURL(join(output, 'projection-runtime.js')).href
  );
  const headers = new Headers();
  const cleanChild = Object.freeze({ name: 'clean', children: [null] });
  const dirtyChild = Object.freeze({ name: 'child', children: [], extra: 'removed' });
  const body = Object.freeze({
    name: 'root',
    children: Object.freeze([dirtyChild, cleanChild]),
    get extension(): never {
      return assert.fail('an unknown extension getter was read');
    },
  });
  const data = { status: 200, headers, mediaType: json, body };
  assert.equal(decodeReadTreeResponse(data).kind, 'invalid-response');
  const projected = projectReadTreeResponse(data);
  assert.equal(projected.kind, 'http');
  assert.equal(projected.headers, headers);
  assert.deepEqual(projected.body, {
    name: 'root',
    children: [{ name: 'child', children: [] }, cleanChild],
  });
  assert.ok(
    typeof projected.body === 'object' && projected.body !== null && 'children' in projected.body,
  );
  assert.ok(Array.isArray(projected.body.children));
  assert.equal(projected.body.children[1], cleanChild);
  assert.ok(Object.hasOwn(body, 'extension'));
  assert.ok(Object.hasOwn(dirtyChild, 'extra'));
  const defaultProjection = projectReadTreeDefaultResponse(data);
  assert.ok(defaultProjection.kind === 'http');
  assert.deepEqual(defaultProjection.body, projected.body);

  const unchanged = projectReadTreeResponse({ ...data, body: cleanChild });
  assert.ok(unchanged.kind === 'http');
  assert.equal(unchanged.body, cleanChild);

  await context.test('projects JSON records and their children from another realm', () => {
    const foreign = runInNewContext('JSON.parse(json)', {
      json: JSON.stringify({ name: 'root', children: [dirtyChild, cleanChild], extension: true }),
    }) as { children: readonly object[] };
    const input = { ...data, body: foreign };
    assert.notEqual(Object.getPrototypeOf(foreign), Object.prototype);
    assert.equal(decodeReadTreeResponse(input).kind, 'invalid-response');
    const result = projectReadTreeResponse(input);
    assert.ok(result.kind === 'http');
    assert.ok(typeof result.body === 'object' && result.body !== null && 'children' in result.body);
    assert.ok(Array.isArray(result.body.children));
    const child: unknown = result.body.children[0];
    assert.ok(typeof child === 'object' && child !== null);
    assert.notEqual(result.body, foreign);
    assert.notEqual(result.body.children, foreign.children);
    assert.notEqual(child, foreign.children[0]);
    assert.equal(result.body.children[1], foreign.children[1]);
    assert.equal(Object.getPrototypeOf(result.body), Object.getPrototypeOf(foreign));
    assert.equal(Object.getPrototypeOf(child), Object.getPrototypeOf(foreign));
    assert.equal(Object.hasOwn(result.body, 'extension'), false);
    assert.equal(Object.hasOwn(child, 'extra'), false);
    assert.equal(Object.hasOwn(foreign, 'extension'), true);
    assert.ok(foreign.children[0] !== undefined && Object.hasOwn(foreign.children[0], 'extra'));
  });

  await context.test('preserves the record boundary and does not read accessors', () => {
    const plan = {
      method: 'GET',
      responses: { '200': { [json]: 0 } },
      nodes: [{ properties: { name: null, children: 1 }, closed: true }, { items: 0 }],
    };
    const nullPrototype = { ...cleanChild, extension: true };
    Object.setPrototypeOf(nullPrototype, null);
    const projectedNull = projectResponseInput({ ...data, body: nullPrototype }, plan).body;
    assert.deepEqual(projectedNull, Object.assign(Object.create(null) as object, cleanChild));

    const foreign: unknown = runInNewContext('JSON.parse(\'{"name":"root","extension":true}\')');
    assert.ok(typeof foreign === 'object' && foreign !== null);
    const unreadable = {
      get(): never {
        return assert.fail('projection read an accessor');
      },
    };
    Object.defineProperties(foreign, { children: { ...unreadable, enumerable: true } });
    Object.defineProperty(foreign, Symbol.toStringTag, unreadable);
    const projectedForeign = projectResponseInput({ ...data, body: foreign }, plan).body;
    assert.ok(typeof projectedForeign === 'object' && projectedForeign !== null);
    assert.equal(Object.hasOwn(projectedForeign, 'extension'), false);
    assert.equal(
      Object.getOwnPropertyDescriptor(projectedForeign, 'children')?.get,
      unreadable.get,
    );

    const opaqueBodies = runInNewContext(
      `[
      new Date(0),
      new (class Record {})(),
      Object.create({}),
      Object.create(Object.assign(Object.create(null), { constructor: Object })),
      Object.create(Object.defineProperty(Object.create(null), 'constructor', unreadable)),
    ]`,
      { unreadable },
    ) as readonly object[];
    for (const opaqueBody of opaqueBodies) {
      const input = { ...data, body: Object.assign(opaqueBody, { extension: true }) };
      assert.equal(projectResponseInput(input, plan), input);
    }
  });

  for (const invalidBody of [
    { children: [], extra: 1 },
    { name: '', children: [], extra: 1 },
    { name: 'root', children: [null, null, null], extra: 1 },
  ])
    assert.equal(projectReadTreeResponse({ ...data, body: invalidBody }).kind, 'invalid-response');

  const cleanVariant = Object.freeze({ kind: 'first', left: 1 });
  const withVariants = {
    ...cleanChild,
    variants: [cleanVariant, { kind: 'third', left: 2, extension: true }],
  };
  const strictDefault = projectReadTreeDefaultResponse({ ...data, body: withVariants });
  assert.ok(strictDefault.kind === 'invalid-response');
  assert.equal(strictDefault.reason, 'schema');
  assert.equal(
    projectReadTreeDefaultResponse({
      ...data,
      body: { ...cleanChild, variants: [cleanVariant] },
    }).kind,
    'http',
  );
  const nested = projectReadTreeResponse({ ...data, body: withVariants });
  assert.ok(nested.kind === 'http');
  assert.deepEqual(nested.body, {
    ...cleanChild,
    variants: [cleanVariant, { kind: 'third', left: 2 }],
  });
  assert.ok(
    typeof nested.body === 'object' &&
      nested.body !== null &&
      'variants' in nested.body &&
      Array.isArray(nested.body.variants) === true,
  );
  assert.equal(nested.body.variants[0], cleanVariant);
  assert.equal(
    projectReadTreeResponse({ ...data, body: { ...withVariants, variants: [null, null, null] } })
      .kind,
    'invalid-response',
  );
  const oneOf = { ...data, status: 201, body: cleanVariant };
  const unchangedVariant = projectReadTreeResponse(oneOf);
  assert.ok(unchangedVariant.kind === 'http');
  assert.equal(unchangedVariant.body, cleanVariant);
  for (const variant of [cleanVariant, { kind: '__proto__', right: 1 }]) {
    const extended = { ...oneOf, body: { ...variant, extension: true } };
    assert.equal(decodeReadTreeResponse(extended).kind, 'invalid-response');
    const projectedVariant = projectReadTreeResponse(extended);
    assert.ok(projectedVariant.kind === 'http');
    assert.deepEqual(projectedVariant.body, variant);
  }
  for (const body of [
    { kind: 'first', left: 1, right: 2, extension: true },
    { kind: 'first', left: 0, extension: true },
    { kind: 'first', extension: true },
    { kind: 'unknown', left: 1, extension: true },
    { left: 1, extension: true },
  ])
    assert.equal(projectReadTreeResponse({ ...oneOf, body }).kind, 'invalid-response');

  const leftDetail = { name: 'child', leftLabel: 'left' };
  const mixedDetail = { ...leftDetail, rightLabel: 'right' };
  for (const child of [{ detail: mixedDetail }, { parts: [mixedDetail] }]) {
    const mixedInput = { ...oneOf, body: { ...cleanVariant, ...child } };
    assert.equal(decodeReadTreeResponse(mixedInput).kind, 'invalid-response');
    assert.equal(projectReadTreeResponse(mixedInput).kind, 'invalid-response');
  }
  const commonDetail = { name: 'child', commonLabel: 'shared' };
  const compatible = projectReadTreeResponse({
    ...oneOf,
    body: {
      ...cleanVariant,
      detail: leftDetail,
      parts: [leftDetail],
      common: { ...commonDetail, extension: true },
      leftOnly: { ...leftDetail, extension: true },
    },
  });
  assert.ok(compatible.kind === 'http');
  assert.deepEqual(compatible.body, {
    ...cleanVariant,
    detail: leftDetail,
    parts: [leftDetail],
    common: commonDetail,
    leftOnly: leftDetail,
  });
  const separate = projectReadTreeResponse({
    ...oneOf,
    status: 203,
    body: { ...cleanVariant, detail: { ...leftDetail, extension: true } },
  });
  assert.ok(separate.kind === 'http');
  assert.deepEqual(separate.body, { ...cleanVariant, detail: leftDetail });

  const overlap = { ...data, status: 202, body: { kind: 'other', right: 1 } };
  assert.equal(projectReadTreeResponse(overlap).kind, 'http');
  assert.equal(
    projectReadTreeResponse({ ...overlap, body: { ...overlap.body, extension: true } }).kind,
    'invalid-response',
  );

  const accessorInput = {
    ...oneOf,
    body: {
      get kind(): never {
        return assert.fail('projection read the discriminator accessor');
      },
      left: 1,
      extension: true,
    },
  };
  assert.equal(
    projectResponseInput(accessorInput, {
      method: 'GET',
      responses: { '201': { [json]: 0 } },
      nodes: [
        { discriminator: 'kind', branches: { first: { node: 1, siblingKeys: [] } } },
        { properties: { kind: null, left: null }, closed: true },
      ],
    }),
    accessorInput,
  );
  const exactWithoutPlan = {
    ...data,
    status: 201,
    mediaType: vendor,
    body: { kind: 'range', count: 1 },
  };
  assert.equal(projectReadTreeResponse(exactWithoutPlan).kind, 'invalid-response');
  const range = projectReadTreeResponse({
    ...data,
    status: 213,
    mediaType: vendor,
    body: { kind: 'range', count: 1, extension: true },
  });
  assert.ok(range.kind === 'http');
  assert.equal(range.variant, '2XX');
  assert.deepEqual(range.body, { kind: 'range', count: 1 });
  const fallback = projectReadTreeResponse({
    ...data,
    status: 418,
    body: { kind: 'default', total: 1, extension: true },
  });
  assert.ok(fallback.kind === 'http');
  assert.equal(fallback.variant, 'default');
  assert.deepEqual(fallback.body, { kind: 'default', total: 1 });
});
