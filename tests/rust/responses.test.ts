import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Operation, Representation, Schema, StatusResponse } from '../../src/core/model.ts';
import { rustModels } from '../../src/rust/models.ts';
import { decoder, rustResponses } from '../../src/rust/responses.ts';
import { rustValidation } from '../../src/rust/validation.ts';

const empty: Representation = { kind: 'empty' };
const text: Representation = { kind: 'text', mediaType: 'text/plain' };
const receipt: Schema = {
  type: 'object',
  properties: { accepted: { type: 'boolean' } },
  required: ['accepted'],
  additionalProperties: false,
};

function json(schema: Schema, status = '200'): Representation {
  return {
    kind: 'json',
    mediaType: 'application/json',
    validation: { schema, pointer: `#/responses/${status}/content/application~1json/schema` },
  };
}

function response(status: string, ...representations: Representation[]): StatusResponse {
  return { status, representations };
}

function operation(...responses: StatusResponse[]): Operation {
  return {
    id: 'checkBatch',
    method: 'GET',
    path: '/batch',
    parameters: [],
    responses,
  };
}

function render(...responses: StatusResponse[]) {
  const op = operation(...responses);
  const models = rustModels({ standalone: true });
  const source = rustResponses(op, {}, models);
  return [decoder([op]), source, ...models.declarations].join('\n');
}

// SDK-SCN-018
void test('empty, JSON null and JSON object successes retain distinct status variants', () => {
  const source = render(
    response('200', json({ type: 'object', additionalProperties: false })),
    response('201', json({ type: 'null' }, '201')),
    response('202', empty),
    response('204', empty),
  );
  assert.match(source, /Result<CheckBatchOutcome, OutcomeDecodeError>/u);
  assert.match(source, /JsonObject<CheckBatchResponse200>/u);
  assert.match(source, /Status201\(CheckBatchResponse201\)/u);
  assert.match(source, /202 if bytes.is_empty\(\) => Ok\(CheckBatchOutcome::Status202\)/u);
  assert.match(source, /204 => Err\(OutcomeDecodeError::UnexpectedBody\(204\)\)/u);
});

// SDK-SCN-020
void test('the original JSON decoder keeps its success type alongside typed HTTP errors', () => {
  const source = render(
    response('200', json(receipt)),
    response('201', json(receipt, '201')),
    response('409', json(receipt, '409')),
    response('503', { kind: 'json', mediaType: 'application/json' }),
    response('4XX', empty),
    response('default', text),
  );
  assert.match(source, /Result<CheckBatchResponse, DecodeError>/u);
  assert.match(source, /200 \| 201 => serde_json::from_slice::<JsonObject<CheckBatchResponse>>/u);
  assert.match(source, /Status409\(CheckBatchResponse409\)/u);
  assert.match(source, /Status503\(serde_json::Value\)/u);
  assert.doesNotMatch(source, /UnexpectedBody|Utf8Error|Status4XX|Statusdefault/u);
});

void test('text and redirect-only operations have separate exact decoders', () => {
  const source = render(response('200', text), response('404', empty));
  assert.match(source, /Result<String, OutcomeDecodeError>/u);
  assert.match(source, /std::str::from_utf8\(bytes\)/u);
  assert.match(render(response('303', empty)), /CheckBatchOutcome::Status303/u);
});

void test('HTML and plain text preserve exact literals, including control characters', () => {
  const source = render(
    response('200', { ...text, mediaType: 'text/html' }),
    response('201', {
      ...text,
      validation: {
        schema: { type: 'string', const: 'saved\n' },
        pointer: '#/responses/201/schema',
      },
    }),
    response('409', {
      ...text,
      validation: { schema: { enum: ['a"b', 'c\r\n'] }, pointer: '#/responses/409/schema' },
    }),
  );
  assert.match(source, /Status200\(String\)/u);
  assert.ok(source.includes(String.raw`!matches!(value, "saved\u{a}")`));
  assert.ok(source.includes(String.raw`!matches!(value, "a\"b" | "c\u{d}\u{a}")`));
  assert.match(source, /Err\(OutcomeDecodeError::UnexpectedText\(status\)\)/u);
});

void test('unsupported responses identify the operation and offending representation', () => {
  assert.throws(() => render(response('2XX', empty)), /Missing success .*checkBatch .*2XX/u);
  assert.throws(() => render(response('200', text, json(receipt))), /checkBatch responses\/200/u);
  assert.throws(
    () => render(response('200', { kind: 'json', mediaType: 'application/json' })),
    /Missing JSON schema .*checkBatch responses\/200/u,
  );
  assert.throws(
    () =>
      render(
        response('200', {
          ...text,
          validation: {
            schema: { type: 'string', minLength: 3 },
            pointer: '#/responses/200/schema',
          },
        }),
      ),
    /text\/plain keyword minLength .*checkBatch at #\/responses\/200\/schema/u,
  );
  assert.throws(
    () =>
      render(
        response('200', {
          ...text,
          validation: { schema: { const: 3 }, pointer: '#/responses/200/schema' },
        }),
      ),
    /Expected a string literal .*checkBatch at #\/responses\/200\/schema/u,
  );
  assert.throws(
    () => render(response('200', { kind: 'binary', mediaType: 'application/octet-stream' })),
    /checkBatch responses\/200\/content\/application\/octet-stream/u,
  );
  assert.throws(() => render(response('200', json({ type: 'number' }))), /Unsupported Rust field/u);
});

// SDK-SCN-021
void test('mixed error bodies keep the legacy JSON error enum exhaustive', () => {
  const source = render(
    response('200', json(receipt)),
    response('404', empty),
    response('500', text),
  );
  assert.match(source, /enum DecodeError \{\s+Status\(u16\),\s+Json\(serde_json::Error\),\s+\}/u);
  assert.match(source, /Result<CheckBatchResponse, DecodeError>/u);
  assert.match(source, /Result<CheckBatchOutcome, OutcomeDecodeError>/u);
  assert.match(source, /decode_check_batch\(200, bytes\).map_err\(OutcomeDecodeError::from\)/u);
});

void test('unrepresentable errors preserve raw bytes without partially declaring DTOs', () => {
  const partial: Schema = {
    type: 'object',
    properties: { reason: { enum: ['busy'] }, score: { type: 'number' } },
  };
  const source = render(
    response('200', json(receipt)),
    response('400', json(partial, '400')),
    response('409', text, json(receipt, '409')),
    response('422', { kind: 'binary', mediaType: 'application/octet-stream' }),
    response(
      '429',
      json({ type: 'object', properties: { 'retry-after': { type: 'string' } } }, '429'),
    ),
    response('500', json({ type: 'object', additionalProperties: true }, '500')),
    response('501'),
    response('503', {
      ...text,
      validation: { schema: { type: 'string', pattern: '^error' }, pointer: '#/503' },
    }),
  );
  for (const status of [400, 409, 422, 429, 500, 501, 503]) {
    assert.ok(source.includes(`Status${status}(Vec<u8>)`));
    assert.ok(
      source.includes(`${status} => Ok(bytes.to_vec()).map(CheckBatchOutcome::Status${status})`),
    );
    assert.ok(!source.includes('CheckBatchResponse' + status));
  }
});

void test('raw fallback does not hide name conflicts or invalid overrides', () => {
  const schema: Schema = {
    type: 'object',
    properties: { errorCode: receipt, error_code: receipt },
  };
  assert.throws(
    () => render(response('200', empty), response('409', json(schema, '409'))),
    /Conflicting Rust fields/u,
  );
  const op = operation(
    response('200', empty),
    response('409', json({ type: 'object', properties: { error: receipt } }, '409')),
  );
  const models = rustModels({ standalone: true });
  assert.throws(
    () => rustResponses(op, { names: { CheckBatchResponse409Error: 'Vec' } }, models),
    /Invalid Rust model Vec/u,
  );
});

// SDK-SCN-023
void test('strict JSON validation receives the proper decoder error type once per model', () => {
  const op = operation(
    response('200', json(receipt)),
    response('201', json(receipt, '201')),
    response('409', json(receipt, '409')),
  );
  const checked: string[] = [];
  const source = rustResponses(op, {}, rustModels({ standalone: true }), {
    ...rustValidation(true),
    response(schema, name, decode, errorType) {
      assert.deepEqual(schema, receipt);
      checked.push(`${name} ${errorType}`);
      return `check_${name}(bytes).and_then(|_| ${decode})`;
    },
  });
  assert.deepEqual(checked, [
    'CheckBatchResponse DecodeError',
    'CheckBatchResponse409 OutcomeDecodeError',
  ]);
  assert.match(source, /200 \| 201 => check_CheckBatchResponse\(bytes\)/u);
  assert.match(source, /409 => check_CheckBatchResponse409\(bytes\)/u);
});

void test('strict plain text and HTML share a schema for Unicode lengths and literals', () => {
  function strictText(schema: Schema) {
    const body = { ...text, validation: { schema, pointer: '#/responses/200/schema' } };
    const op = operation(
      response('200', body),
      response('400', { ...body, mediaType: 'text/html' }),
    );
    const checks = rustValidation(true);
    return [
      rustResponses(op, {}, rustModels({ standalone: true }), checks),
      ...checks.declarations,
    ].join('\n');
  }
  const source = strictText({ type: 'string', minLength: 1, maxLength: 2, enum: ['☃', '🛸'] });
  assert.equal(source.match(/_validate_string\(&_SCHEMA_0, value\)/gu)?.length, 2);
  assert.equal(source.match(/static _SCHEMA_/gu)?.length, 1);
  assert.ok(source.includes('\\"minLength\\":1'));
  assert.ok(source.includes('\\"maxLength\\":2'));
  assert.ok(source.includes('\\"enum\\":[\\"☃\\",\\"🛸\\"]'));
  for (const maxLength of [-1, 0.1, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(
      () => strictText({ type: 'string', maxLength }),
      /Invalid Rust maxLength at checkBatch/u,
    );
});

// SDK-SCN-025
void test('strict lookahead patterns in modeled HTTP errors do not fall back to raw bytes', () => {
  const schema = { type: 'string', pattern: '(?=a)' } as const;
  for (const body of [
    json(schema, '422'),
    { ...text, validation: { schema, pointer: '#/responses/422/schema' } },
  ]) {
    const op = operation(response('200', empty), response('422', body));
    const checks = rustValidation(true);
    const source = rustResponses(op, {}, rustModels({ standalone: true }), checks);
    assert.doesNotMatch(source, /Status422\(Vec<u8>\)/u);
    assert.match(source, /_validate_(?:json|string)\(&_SCHEMA_0,/u);
    assert.ok(checks.declarations.join('').includes(schema.pattern));
  }
});

void test('a custom model name requires a shared JSON success schema', () => {
  const op = operation(response('200', json(receipt)));
  const options = { response: 'Receipt' };
  const models = rustModels({ standalone: true });
  assert.match(rustResponses(op, options, models), /Result<Receipt, DecodeError>/u);
  const mixed = { ...op, responses: [...op.responses, response('204', empty)] };
  assert.throws(() => rustResponses(mixed, options, models), /shared JSON .*checkBatch/u);
});
