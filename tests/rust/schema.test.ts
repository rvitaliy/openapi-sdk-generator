import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Operation, Schema, SchemaComponents, SchemaObject } from '../../src/core/model.ts';
import { normalizeRustOperation } from '../../src/rust/schema.ts';

const ref = (name: string) => ({ $ref: '#/components/schemas/' + name });
const text = { type: 'string' } as const;
function closed(properties: SchemaComponents, required = Object.keys(properties)): SchemaObject {
  return { type: 'object', additionalProperties: false, properties, required };
}

function submit(schema: Schema): Operation {
  return {
    id: 'submitRecords',
    method: 'POST',
    path: '/records',
    parameters: [],
    requestBody: { required: true, schema },
    responses: [],
  };
}

function request(schema: Schema, components: SchemaComponents = {}) {
  return normalizeRustOperation(submit(schema), components).requestBody?.schema;
}

// SDK-SCN-018
void test('projects and resolves nested references separately for parameters, requests and responses', () => {
  const components: SchemaComponents = {
    Label: text,
    Record: closed({
      serial: { ...text, readOnly: true },
      input: { ...text, writeOnly: true },
      label: ref('Label'),
      tags: { type: 'object', additionalProperties: ref('Label') },
    }),
    Rows: { type: 'array', items: ref('Record') },
    Unused: ref('Unused'),
  };
  const operation: Operation = {
    ...submit(closed({ current: ref('Rows'), previous: ref('Rows') })),
    parameters: [{ in: 'query', name: 'filter', required: false, schema: ref('%4cabel') }],
    responses: [
      {
        status: '200',
        representations: [
          {
            kind: 'json',
            validation: {
              pointer: '#/components/responses/Records/content/application~1json/schema',
              schema: ref('Rows'),
            },
          },
        ],
      },
    ],
  };
  const before = structuredClone({ components, operation });
  const result = normalizeRustOperation(operation, components);
  const fields: SchemaComponents = {
    label: text,
    tags: { type: 'object', additionalProperties: text },
  };
  const rows: SchemaObject = {
    type: 'array',
    items: closed({ input: { ...text, writeOnly: true }, ...fields }),
  };
  assert.deepEqual(result.requestBody?.schema, closed({ current: rows, previous: rows }));
  assert.deepEqual(result.parameters[0]?.schema, text);
  assert.deepEqual(result.responses[0]?.representations[0]?.validation?.schema, {
    type: 'array',
    items: closed({ serial: { ...text, readOnly: true }, ...fields }),
  });
  assert.deepEqual({ components, operation }, before);
  assert.deepEqual(normalizeRustOperation(operation, components), result);
});

void test('resolves tuple, nullable and discriminator references without traversing instance data', () => {
  const components: SchemaComponents = {
    Label: text,
    Unset: { type: 'null' },
    TupleItem: closed({ name: ref('Label') }),
  };
  const tuple: SchemaObject = {
    type: 'array',
    prefixItems: [ref('TupleItem')],
    items: false,
    minItems: 1,
    maxItems: 1,
  };
  const annotated = { ...text, default: ref('Missing') };
  assert.deepEqual(
    request(
      closed({
        pair: tuple,
        name: { oneOf: [ref('Label'), ref('Unset')] },
        note: annotated,
      }),
      components,
    ),
    closed({
      pair: { ...tuple, prefixItems: [closed({ name: text })] },
      name: { oneOf: [text, { type: 'null' }] },
      note: annotated,
    }),
  );
});

// SDK-SCN-019
void test('intersects sibling and allOf refinements without opening a closed object', () => {
  const range = { type: 'integer', minimum: 0, maximum: 100 } as const;
  const samples = { type: 'array', items: range, minItems: 1, uniqueItems: true } as const;
  const components = { Base: closed({ samples, note: text }, ['samples']) };
  const schema: Schema = {
    ...ref('Base'),
    required: ['note'],
    allOf: [
      { properties: { samples: { items: { maximum: 30 }, maxItems: 4, uniqueItems: false } } },
      { properties: { samples: { items: { minimum: 5 }, minItems: 2 }, extra: text } },
    ],
  };
  assert.deepEqual(
    request(schema, components),
    closed(
      {
        samples: {
          ...samples,
          items: { ...range, minimum: 5, maximum: 30 },
          minItems: 2,
          maxItems: 4,
        },
        note: text,
      },
      ['note', 'samples'],
    ),
  );
});

void test('narrows discriminator values across oneOf branches and removes impossible alternatives', () => {
  const branch = (...events: string[]) =>
    closed({ event: { type: 'string', enum: events }, data: text });
  const components = {
    Event: { oneOf: [ref('Settings'), branch('created'), branch('deleted')] },
    Settings: branch('saved', 'reset'),
  };
  const refine = (...events: string[]) =>
    request(
      {
        allOf: [ref('Event'), { type: 'object', properties: { event: { enum: events } } }],
      },
      components,
    );
  assert.deepEqual(refine('saved', 'created'), { oneOf: [branch('saved'), branch('created')] });
  assert.deepEqual(refine('reset'), branch('reset'));
  assert.throws(() => refine('unknown'), /Unsatisfiable.*allOf.*submitRecords/u);
});

void test('preserves nullable values and applies typed map constraints only to undeclared keys', () => {
  const nullable: SchemaObject = { type: ['integer', 'null'], minimum: 0 };
  const value = closed({ free: text, count: nullable, alias: { oneOf: [text, { const: null }] } });
  const limits: SchemaObject = {
    properties: { free: { minLength: 2 }, alias: true },
    additionalProperties: { maximum: 10 },
  };
  assert.deepEqual(
    request({ allOf: [value, limits] }),
    closed({
      free: { ...text, minLength: 2 },
      count: { ...nullable, maximum: 10 },
      alias: { oneOf: [text, { const: null }] },
    }),
  );
  assert.throws(() => request({ type: 'object', const: null }), /Unsatisfiable.*submitRecords/u);
});

void test('accepts pairwise disjoint object alternatives and rejects an overlap in any pair', () => {
  const cases = [closed({}), closed({ left: text }), closed({ right: text })];
  assert.deepEqual(request({ oneOf: cases }), { oneOf: cases });
  const tags = [
    closed({ event: { const: 'start' } }),
    closed({ event: { enum: ['stop', 'pause'] } }),
  ];
  assert.deepEqual(request({ oneOf: tags }), { oneOf: tags });
  for (const choices of [
    [...tags, closed({ event: { enum: ['start', 'resume'] } })],
    [closed({}), closed({ optional: text }, [])],
    [closed({ left: text, right: text }, ['left']), closed({ left: text, right: text }, ['right'])],
    [closed({ event: { const: 'a' } }, []), closed({ event: { const: 'b' } }, [])],
  ])
    assert.throws(
      () => request({ oneOf: choices }),
      /Ambiguous.*oneOf.*#\/paths\/~1records.*oneOf\/\d.*submitRecords/u,
    );
});

// SDK-SCN-030, SDK-SCN-031
void test('resolve disjoint string patterns and literals without dropping the alternatives', () => {
  const code = { ...text, pattern: '^ST-[0-9]+$' };
  const literal = { const: 'automatic' };
  const modes = { ...text, enum: ['nearest', 'first'] };
  for (const key of ['oneOf', 'anyOf'] as const) {
    for (const values of [
      [code, literal, modes],
      [modes, literal, code],
    ]) {
      const schema = { [key]: values };
      assert.deepEqual(request(schema), schema);
      assert.deepEqual(request({ [key]: [...values, { type: 'null' }] }), {
        [key]: [schema, { type: 'null' }],
      });
    }
    assert.deepEqual(request({ [key]: [ref('Code'), modes] }, { Code: code }), {
      [key]: [code, modes],
    });
    for (const other of [
      { const: 'ST-42' },
      { ...text, enum: ['nearest', 'ST-42'] },
      { ...text, pattern: '^AB-' },
      text,
    ]) {
      assert.throws(() => request({ [key]: [other, code] }), /Ambiguous.*\/1.*submitRecords/u);
    }
  }
});

void test('diagnoses unresolved references, cycles and unsupported intersections at selected locations', () => {
  assert.throws(
    () => request(closed({ 'a/b': ref('Unknown') })),
    /Unresolved reference.*properties\/a~1b\/\$ref.*submitRecords/u,
  );
  assert.throws(
    () =>
      request(ref('Tree'), {
        Tree: closed({ children: { type: 'array', items: ref('Tree') } }),
      }),
    /Recursive.*Tree.*#\/components\/schemas\/Tree\/properties\/children\/items\/\$ref.*submitRecords/u,
  );
  assert.throws(() => request({ not: text }), /Unsupported.*not.*\/not.*submitRecords/u);
  assert.throws(
    () => request({ allOf: [text, { pattern: 'a' }, { pattern: 'b' }] }),
    /Unsupported.*allOf.*pattern.*submitRecords/u,
  );
  for (const allOf of [
    [closed({}), closed({ extra: text })],
    [closed({ n: { type: 'integer', maximum: 4 } }), { properties: { n: { minimum: 5 } } }],
    [closed({ kind: { const: 'a' } }), { properties: { kind: { const: 'b' } } }],
    [closed({ value: text }), { properties: { value: { type: 'integer' } } }],
  ] satisfies Schema[][])
    assert.throws(() => request({ allOf }), /Unsatisfiable.*allOf.*submitRecords/u);
});

// SDK-SCN-022
void test('checks variants after allOf supplies the required tag, including across references', () => {
  const Base = closed({ event: text });
  const variant = (event: string) => ({ properties: { event: { const: event } } });
  const Variants = { oneOf: [variant('open'), variant('close')] };
  const components = { Base, Variants };
  const expected = {
    oneOf: ['open', 'close'].map((event) => closed({ event: { ...text, const: event } })),
  };
  for (const shape of [
    { ...Base, ...Variants },
    { allOf: [Base, Variants] },
    { allOf: [ref('Variants'), ref('Base')] },
    { ...ref('Base'), ...Variants },
  ])
    assert.deepEqual(request(shape, components), expected);

  const wrapped = { type: 'array', items: ref('Variants') } as const;
  assert.deepEqual(request({ allOf: [wrapped, { items: Base }] }, components), {
    type: 'array',
    items: expected,
  });
  for (const schema of [
    { allOf: [{ ...Base, required: [] }, ref('Variants')] },
    { allOf: [Base, { oneOf: [variant('open'), variant('open')] }] },
    closed({ event: wrapped }),
    { type: 'object', additionalProperties: ref('Variants') },
  ] satisfies Schema[])
    assert.throws(() => request(schema, components), /Ambiguous.*oneOf/u);
});

void test('normalizes flat and referenced nullable events and rejects overlaps under null', () => {
  const choices = ['open', 'close'].map((event) => closed({ event: { const: event } }));
  const nil = { type: 'null' } as const;
  for (const key of ['oneOf', 'anyOf'] as const) {
    const Event = { [key]: choices };
    const expected = { [key]: [Event, nil] };
    assert.deepEqual(request({ [key]: [ref('Event'), nil] }, { Event }), expected);
    assert.deepEqual(request({ [key]: [nil, ...choices] }), expected);
    for (const parts of [
      [nil, ...choices, closed({ event: { const: 'open' } })],
      [nil, ref('Event'), { const: null }],
      [nil, { [key]: [nil, ref('Event')] }],
    ])
      assert.throws(() => request({ [key]: parts }, { Event }), /Ambiguous/u);
  }
});

// SDK-SCN-021
void test('only unsupported error shapes fall back to raw bytes, independently by status', () => {
  const components = { Problem: { not: text }, Loop: ref('Loop') };
  const status = (status: string, schema: Schema) => ({
    status,
    representations: [{ kind: 'json' as const, validation: { schema, pointer: '#/' + status } }],
  });
  const normalize = (...responses: Operation['responses']) =>
    normalizeRustOperation({ ...submit(text), responses }, components).responses;
  const ambiguous = { oneOf: [text, text] };
  const mixed = { status: '409', representations: [{ kind: 'json' }, { kind: 'text' }] } as const;
  assert.deepEqual(
    normalize(
      status('400', ref('Problem')),
      mixed,
      status('422', ambiguous),
      status('500', ref('Problem')),
      status('503', text),
      status('200', text),
    ),
    [
      ...['400', '409', '422', '500'].map((status) => ({ status, representations: [] })),
      status('503', text),
      status('200', text),
    ],
  );
  for (const code of ['200', '303', '4XX', 'default'])
    assert.throws(() => normalize(status(code, ambiguous)), /Ambiguous.*oneOf/u);
  assert.throws(() => normalize(status('400', ref('Missing'))), /Unresolved reference/u);
  assert.throws(() => normalize(status('500', ref('Loop'))), /Recursive Rust reference/u);
  assert.throws(
    () =>
      normalize({
        status: '409',
        representations: [
          ...status('409', ref('Problem')).representations,
          ...status('409', ref('Missing')).representations,
        ],
      }),
    /Unresolved reference/u,
  );
  assert.throws(
    () => normalize(status('400', ref('Problem')), status('200', ref('Problem'))),
    /Unsupported Rust keyword not/u,
  );
});
