import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Operation, SchemaObject } from '../../src/core/model.ts';
import { renderRust } from '../../src/rust/generate.ts';

function operation(schema: SchemaObject): Operation {
  return {
    id: 'savePalette',
    path: '/palette',
    method: 'POST',
    parameters: [],
    requestBody: { required: true, schema },
    responses: ['201', '409'].map((status) => ({
      status,
      representations: [
        {
          kind: 'json',
          mediaType: 'application/json',
          validation: { schema, pointer: '#/schema' },
        },
      ],
    })),
  };
}

// Inspect the JSON embedded in the Rust string literal, independently of
// schema field ordering and generated helper names.
function embedded(source: string): SchemaObject[] {
  const schemas = source.matchAll(/_compile_schema\((".+")\)\);/gu);
  return Array.from(schemas, ([, literal]) => JSON.parse(JSON.parse(literal!)));
}

// SDK-SCN-021, SDK-SCN-023, SDK-SCN-026
void test('shape remains the default and strict checks are shared across equal bodies', () => {
  const op = operation({
    type: 'object',
    required: ['levels'],
    additionalProperties: false,
    properties: {
      levels: {
        type: 'array',
        uniqueItems: true,
        items: { type: 'integer', minimum: -3, maximum: 3 },
      },
    },
  });
  const original = renderRust([op], {});
  assert.equal(renderRust([op], { validation: 'shape' }), original);
  assert.doesNotMatch(original, /jsonschema::|PrepareError/u);
  for (const transport of ['portable', 'ureq', 'reqwest'] as const) {
    const source = renderRust([op], { transport, validation: 'strict' });
    assert.deepEqual(embedded(source), [op.requestBody!.schema]);
    assert.equal(source.match(/std::sync::LazyLock::new/gu)?.length, 1);
    assert.equal(source.match(/_validate_json\(&_SCHEMA_0, bytes\)/gu)?.length, 2);
    assert.equal(source.match(/serde_json::to_vec\(body\)/gu)?.length, 1);
    assert.match(source, /_validate_json\(&_SCHEMA_0, &json\).map_err\(PrepareError::Json\)/u);
    assert.match(source, /jsonschema::draft202012::options\(\)\s*\.offline\(\)/u);
    assert.match(source, /\.should_validate_formats\(true\)/u);
    assert.doesNotMatch(source, /as f64|\.unwrap\(\)|\.expect\(/u);
    if (transport !== 'reqwest') assert.doesNotMatch(source, /reqwest::|tokio::/u);
    if (transport !== 'ureq') assert.doesNotMatch(source, /ureq::/u);
  }
});

// SDK-SCN-038, SDK-SCN-039
void test('only form modules need the serializer and strict forms avoid a JSON byte buffer', () => {
  const schema = {
    type: 'object',
    additionalProperties: false,
    required: ['name'],
    properties: { name: { type: 'string', minLength: 1 } },
  } as const;
  const op = operation(schema);
  const form: Operation = {
    ...op,
    requestBody: {
      required: true,
      schema,
      form: { fields: [{ name: 'name', required: true }], minProperties: 0, maxProperties: 1 },
    },
    responses: [{ status: '204', representations: [{ kind: 'empty' }] }],
  };
  for (const transport of ['portable', 'ureq', 'reqwest'] as const) {
    const query: Operation = {
      ...op,
      parameters: [{ name: 'filter', in: 'query', required: false, schema: { type: 'string' } }],
    };
    assert.doesNotMatch(renderRust([query], { transport }), /form_urlencoded::/u);
    const shape = renderRust([form], { transport });
    assert.match(shape, /form_urlencoded::Serializer::new/u);
    assert.doesNotMatch(shape, /serde_json::to_value|jsonschema::/u);
    const strict = renderRust([form], { transport, validation: 'strict' });
    assert.match(
      strict,
      /serde_json::to_value\(body\)[\s\S]*_validate_value\(&[\s\S]*form\.append_pair/u,
    );
    assert.doesNotMatch(strict, /serde_json::to_vec\(body\)|_validate_json\(/u);
  }
});

// SDK-SCN-024
void test('embed only validation keywords without deleting similarly named fields', () => {
  const schema = { type: 'string', pattern: '^(?:abc|xyz)-[0-9]{2}$' } as const;
  const op = operation({
    type: 'object',
    additionalProperties: false,
    required: ['items', 'tag'],
    properties: {
      items: { type: 'array', items: { ...schema, description: 'hidden note' } },
      tag: schema,
      examples: { type: 'string', format: 'email', default: 'hidden value' },
      description: { type: 'string', examples: ['hidden example'] },
    },
  });
  for (const transport of ['portable', 'ureq', 'reqwest'] as const) {
    const shape = renderRust([op], { transport });
    assert.doesNotMatch(shape, /jsonschema::/u);
    const strict = renderRust([op], { transport, validation: 'strict' });
    assert.equal(embedded(strict).length, 1);
    assert.deepEqual(embedded(strict)[0]?.properties, {
      items: { type: 'array', items: schema },
      tag: schema,
      examples: { type: 'string', format: 'email' },
      description: { type: 'string' },
    });
    assert.doesNotMatch(strict, /hidden|_validate_string/u);
  }
});

// SDK-SCN-025
void test('pass valid advanced patterns to the Rust engine without interpreting them', () => {
  const schema = (pattern: string) =>
    operation({
      type: 'object',
      additionalProperties: false,
      properties: { tag: { type: 'string', pattern } },
    });
  for (const pattern of ['^(?=abc)', '(?<!x)y', '(a+)\\1', '\\btag', '\\p{Letter}', 'a$b']) {
    const op = schema(pattern);
    assert.deepEqual(embedded(renderRust([op], { validation: 'strict' })), [
      op.requestBody!.schema,
    ]);
    assert.doesNotThrow(() => renderRust([schema(pattern)], { validation: 'shape' }));
  }
});

void test('strict rejects an unsupported combination or a precision-losing constraint', () => {
  const op = operation({ type: 'string' });
  assert.throws(
    () =>
      renderRust([op], {
        transport: 'external',
        validation: 'strict',
        operations: { savePalette: {} },
      }),
    /Strict validation requires reqwest, portable or ureq/u,
  );
  assert.throws(
    () => renderRust([op], { validation: 'invalid' as 'shape' }),
    /Unknown Rust validation/u,
  );
  for (const schema of [
    { type: 'string', maxLength: Number.MAX_SAFE_INTEGER + 1 },
    { type: 'integer', multipleOf: 0.25 },
  ] satisfies SchemaObject[]) {
    assert.throws(
      () => renderRust([operation(schema)], { validation: 'strict' }),
      /(?:maxLength|multipleOf).*SavePaletteRequest/u,
    );
  }
});

void test('preserve string slices and check their allowed values in strict reqwest requests', () => {
  const op = operation({
    type: 'object',
    additionalProperties: false,
    required: ['colors'],
    properties: { colors: { type: 'array', items: { type: 'string', enum: ['RED', 'GREEN'] } } },
  });
  const source = renderRust([op], { validation: 'strict' });
  assert.match(source, /colors: &'a \[String\]/u);
  assert.match(source, /colors: Vec<String>/u);
  assert.deepEqual(embedded(source), [op.requestBody!.schema]);
  assert.match(source, /_validate_json\(&_SCHEMA_0, &json\)/u);
  assert.doesNotMatch(source, /mod _wire_/u);
});
