import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SchemaObject } from '../../src/core/model.ts';
import { rustModels, UnsupportedRustModel } from '../../src/rust/models.ts';

function closed(properties: Record<string, SchemaObject>): SchemaObject {
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    required: Object.keys(properties),
  };
}

const person = closed({ reference: closed({ value: { type: 'string' } }) });
const first = closed({ workflow: { const: 'FIRST' }, seal: { type: 'null' } });
const second = closed({ workflow: { const: 'SECOND' }, generation: { type: 'string' } });
const pair: SchemaObject = {
  type: 'array',
  prefixItems: [first, second],
  items: false,
  minItems: 2,
  maxItems: 2,
};

void test('Rust arrays require object elements and tuples retain each position and literal', () => {
  const models = rustModels();
  models.add(
    'Receipt',
    closed({
      persons: { type: 'array', items: person },
      outcomes: pair,
    }),
    false,
    { ReceiptPersonsItem: 'Person', ReceiptOutcomes0: 'Primary', ReceiptOutcomes1: 'Secondary' },
  );
  const result = models.declarations.join('\n');
  assert.match(result, /persons: Vec<JsonObject<Person>>/u);
  assert.match(
    result,
    /deserialize_with = "require_object"\)\]\s+pub\(crate\) reference: PersonReference/u,
  );
  assert.match(result, /outcomes: \(JsonObject<Primary>, JsonObject<Secondary>\)/u);
  assert.match(result, /PrimaryWorkflow \{\s+First => "FIRST"/u);
  assert.match(result, /SecondaryWorkflow \{\s+Second => "SECOND"/u);
  assert.match(
    result,
    /deserialize_with = "serde::Deserialize::deserialize"\)\]\s+pub\(crate\) seal: \(\)/u,
  );
  assert.equal(result.match(/pub\(crate\) struct JsonObject</gu)?.length, 1);
  assert.doesNotMatch(result, /fn nullable_object/u);
});

void test('Rust rejects open array elements, dynamic tuple tails and unsupported tuple sizes', () => {
  for (const array of [
    { type: 'array', items: { ...person, additionalProperties: true } },
    { ...pair, items: { type: 'string' } },
    { ...pair, minItems: 1 },
    { ...pair, maxItems: 3 },
    { ...pair, prefixItems: [first, false] },
    { ...pair, prefixItems: [first, { ...second, required: [] }] },
    { ...pair, prefixItems: [], minItems: 0, maxItems: 0 },
    { ...pair, prefixItems: Array.from({ length: 17 }, () => first), minItems: 17, maxItems: 17 },
  ] satisfies SchemaObject[]) {
    assert.throws(
      () => rustModels().add('Receipt', closed({ outcomes: array }), false),
      /Expected .*Rust/u,
    );
  }
  assert.throws(
    () =>
      rustModels().add('Receipt', closed({ outcomes: pair }), false, {
        ReceiptOutcomes0: 'Shared',
        ReceiptOutcomes1: 'Shared',
      }),
    /Conflicting Rust DTO Shared/u,
  );
});

function standalone(schema: SchemaObject, request = false) {
  const models = rustModels({ standalone: true });
  models.add('Packet', schema, request);
  return models.declarations.join('\n');
}

// SDK-SCN-017
void test('keyword fields and mixed enum spellings preserve the wire text without injecting Rust', () => {
  const source = standalone(
    closed({
      use: { enum: ['Google', 'sig', 'session_start', '1v1', 'read/only', 'a-b', 'x"\\\n'] },
      type: { type: 'string' },
      part_id: { type: 'string' },
    }),
  );
  assert.match(source, /rename = "use"\)\]\s+pub\(crate\) use_: PacketUse/u);
  assert.match(source, /rename = "type"\)\]\s+pub\(crate\) type_: String/u);
  assert.match(source, /rename = "part_id"\)\]\s+pub\(crate\) part_id: String/u);
  for (const spelling of [
    'Google => "Google"',
    'Sig => "sig"',
    'SessionStart => "session_start"',
    'V1v1 => "1v1"',
    'ReadOnly => "read/only"',
    'AB => "a-b"',
    String.raw`X => "x\"\\\u{a}"`,
  ])
    assert.ok(source.includes(spelling), spelling);
});

void test('rejects conflicting field and variant names and invalid literal types', () => {
  const field = { type: 'boolean' } as const;
  for (const [left, right] of [
    ['use', 'use_'],
    ['partId', 'part_id'],
  ] as const)
    assert.throws(
      () => standalone(closed({ [left]: field, [right]: field })),
      /Conflicting Rust fields Packet/u,
    );
  for (const values of [
    ['OPEN', 'open'],
    ['1v1', 'v1v1'],
    ['a/b', 'a_b'],
  ])
    assert.throws(() => standalone({ enum: values }), /Conflicting Rust variant Packet/u);
  for (const schema of [
    { type: 'string', const: 1 },
    { enum: [1, 'two'] },
    { enum: [1.5] },
    { enum: [] },
    { const: Number.MAX_SAFE_INTEGER + 1 },
  ] satisfies SchemaObject[])
    assert.throws(() => standalone(schema), /Rust enum or const/u);
});

// SDK-SCN-018
void test('request slices borrow nested event variants, checked literals and integer arrays', () => {
  const events = {
    oneOf: [
      closed({ event: { enum: ['sample_start', 'sample_end'] }, label: { type: 'string' } }),
      closed({
        event: { const: 'reset' },
        points: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 } },
      }),
    ],
  } satisfies SchemaObject;
  const source = standalone(
    closed({
      events: { type: 'array', items: events },
      accepted: { const: true },
      schema: { type: 'integer', enum: [1, -2] },
      session: { type: 'null' },
    }),
    true,
  );
  assert.match(source, /events: &'a \[PacketEventsItem<'a>\]/u);
  assert.match(source, /tag = "event"/u);
  for (const variant of ['SampleStart', 'SampleEnd'])
    assert.ok(source.includes(`${variant} { label: &'a str }`));
  assert.match(source, /Reset \{ points: &'a \[i32\] \}/u);
  assert.match(source, /PacketAccepted, bool \{\s+True => true,/u);
  assert.match(source, /PacketSchema, i64 \{\s+V1 => 1,\s+Negative2 => -2,/u);
  assert.match(source, /session: \(\)/u);
});

// SDK-SCN-019
void test('required and optional nullable fields retain missing, null and present states', () => {
  const source = standalone({
    ...closed({
      required: { type: ['integer', 'null'] },
      note: { oneOf: [{ type: 'string' }, { type: 'null' }] },
      extra: closed({}),
    }),
    required: ['required'],
  });
  assert.match(
    source,
    /deserialize_with = "serde::Deserialize::deserialize"\)\]\s+pub\(crate\) required: Option<i64>/u,
  );
  assert.match(
    source,
    /default, deserialize_with = "_deserialize_present", skip_serializing_if = "Option::is_none"\)\]\s+pub\(crate\) note: Option<Option<String>>/u,
  );
  assert.match(source, /extra: Option<JsonObject<PacketExtra>>/u);
  assert.equal(source.match(/fn _deserialize_present/gu)?.length, 1);
  assert.match(
    standalone({ oneOf: [first, second] }),
    /serde\(untagged,[^]*Variant1 [^]*Variant2 /u,
  );
});

void test('integer widths cover declared ranges, map values and arrays without truncation', () => {
  const source = standalone(
    closed({
      small: { type: 'integer', minimum: -2147483648, maximum: 2147483647 },
      wide: { type: 'integer', minimum: 0, maximum: 2592000000 },
      count: { type: 'integer', minimum: 0, maximum: 4294967295 },
      bytesPerDay: { type: 'integer', exclusiveMinimum: -1, exclusiveMaximum: 4294967296 },
      bytes: { type: 'object', additionalProperties: { type: 'integer', minimum: 0 } },
      delta: { type: 'array', items: { type: 'integer', minimum: -1, maximum: 4294967295 } },
    }),
  );
  assert.match(source, /small: i32/u);
  assert.match(source, /wide: u32/u);
  assert.match(source, /count: u32/u);
  assert.match(source, /bytes_per_day: u32/u);
  assert.match(source, /bytes: std::collections::BTreeMap<String, u64>/u);
  assert.match(source, /delta: Vec<i64>/u);
  for (const bounds of [
    { minimum: 2, maximum: 1 },
    { maximum: 2 ** 53 },
    { exclusiveMinimum: 1, exclusiveMaximum: 2 },
  ])
    assert.throws(() => standalone({ type: 'integer', ...bounds }), /integer minimum or maximum/u);
  assert.throws(
    () => standalone({ ...person, additionalProperties: { type: 'integer' } }),
    /typed additionalProperties/u,
  );
});

void test('only standalone responses may ignore undeclared properties of a named object shape', () => {
  const shape = {
    type: 'object',
    properties: {
      sizes: { type: 'object', additionalProperties: { type: 'integer', minimum: 0 } },
    },
    required: ['sizes'],
  } satisfies SchemaObject;
  const source = standalone(closed({ result: shape, results: { type: 'array', items: shape } }));
  assert.match(
    source,
    /serde\(rename_all = "camelCase"\)\]\s+pub\(crate\) struct PacketResult \{\s+pub\(crate\) sizes: std::collections::BTreeMap<String, u64>/u,
  );
  assert.match(
    source,
    /deserialize_with = "require_object"\)\]\s+pub\(crate\) result: PacketResult/u,
  );
  assert.match(source, /results: Vec<JsonObject<PacketResultsItem>>/u);
  assert.throws(() => standalone(shape, true), /closed Rust DTO/u);
  assert.throws(() => rustModels().add('Packet', shape, false), /closed Rust DTO/u);
  assert.throws(
    () => standalone({ ...shape, additionalProperties: true }),
    /typed additionalProperties/u,
  );
});

// SDK-SCN-021
void test('released transports preserve string collections and portable retains typed items', () => {
  const color = { type: 'string', enum: ['RED', 'GREEN'] } as const;
  const palette = closed({
    colors: { type: 'array', items: color },
    tags: { type: 'array', items: { type: 'string', const: 'tag' } },
    primary: color,
  });
  for (const standalone of [true, false]) {
    const models = rustModels({ standalone });
    models.add('SetPalette', palette, true);
    models.add('Palette', palette, false);
    const source = models.declarations.join('\n');
    for (const field of ['colors', 'tags']) {
      assert.ok(source.includes(field + ": &'a [String]"));
      assert.ok(source.includes(field + ': Vec<String>'));
    }
    assert.match(source, /primary: SetPalettePrimary/u);
    assert.doesNotMatch(source, /ColorsItem|TagsItem/u);
  }
  const portable = rustModels({ standalone: true, preserveStringArrays: false });
  portable.add('Palette', palette, false);
  assert.match(portable.declarations.join('\n'), /colors: Vec<PaletteColorsItem>/u);
});

void test('probing unsupported response models leaves no declarations or reserved names', () => {
  const models = rustModels({ standalone: true });
  const invalid = closed({ nested: person, ratio: { type: 'number' } });
  assert.throws(() => models.probe('Problem', invalid, false), UnsupportedRustModel);
  assert.throws(() => models.probe('Problem', { enum: ['a', 1] }, false), UnsupportedRustModel);
  assert.deepEqual(models.declarations, []);
  assert.equal(models.has('ProblemNested'), false);
  assert.equal(models.add('Problem', person, false), 'Problem');
  assert.throws(
    () => models.probe('Problem', { enum: ['a', 'A'] }, false),
    (error) => error instanceof Error && !(error instanceof UnsupportedRustModel),
  );
});

// SDK-SCN-022
void test('nullable event fields preserve presence while retaining the tagged object shape', () => {
  const event = {
    oneOf: [
      { oneOf: [closed({ event: { const: 'open' } }), closed({ event: { const: 'close' } })] },
      { type: 'null' },
    ],
  } satisfies SchemaObject;
  const schema = { ...closed({ current: event, previous: event }), required: ['current'] };
  const source = standalone(schema);
  assert.match(source, /tag = "event"[^]*Open \{\}[^]*Close \{\}/u);
  assert.match(
    source,
    /deserialize_with = "nullable_object"\)\]\s+pub\(crate\) current: Option<PacketCurrent>/u,
  );
  assert.match(source, /previous: Option<Option<JsonObject<PacketPrevious>>>/u);
  assert.match(standalone(schema, true), /previous: Option<Option<PacketPrevious>>/u);
  assert.match(standalone(event), /type Packet = Option<JsonObject<PacketValue>>/u);
});
