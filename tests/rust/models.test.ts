import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SchemaObject } from '../../src/core/model.ts';
import { rustModels } from '../../src/rust/models.ts';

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
