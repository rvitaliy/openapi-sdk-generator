import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Operation } from '../../src/core/model.ts';
import { rustErrors } from '../../src/rust/errors.ts';
import { rustModels } from '../../src/rust/models.ts';

function operation(id: string, codes: Record<string, readonly string[]>): Operation {
  return {
    id,
    method: 'POST',
    path: '/' + id,
    parameters: [],
    responses: Object.entries(codes).map(([status, values]) => ({
      status,
      representations: [
        {
          mediaType: 'application/json',
          kind: 'json',
          validation: {
            pointer: '#',
            schema: {
              type: 'object',
              properties: { code: { type: 'string', enum: values } },
              required: ['code'],
            },
          },
        },
      ],
    })),
  };
}

void test('Rust errors preserve lookup-only codes and reject ambiguous or divergent endpoint mappings', () => {
  const errors = rustErrors();
  errors.add('Rejection', operation('save', { 409: ['CONFLICT', 'VERSION_CHANGED'] }), false);
  errors.add('Rejection', operation('write', { 409: ['VERSION_CHANGED', 'CONFLICT'] }), false);
  errors.add(
    'Rejection',
    operation('lookup', { 409: ['CONFLICT', 'VERSION_CHANGED'], 404: ['NOT_FOUND'] }),
    true,
  );
  const models = rustModels();
  const output = errors.render(models).join('');
  assert.match(output, /Self::NotFound => lookup && status == 404/u);
  assert.match(output, /Self::VersionChanged => status == 409/u);
  assert.throws(
    () => errors.add('Rejection', operation('another', { 409: ['CONFLICT'] }), false),
    /Incompatible Rust error codes/u,
  );
  assert.throws(
    () => errors.add('Rejection', operation('duplicate', { 400: ['A'], 409: ['A'] }), false),
    /ambiguous Rust error code/u,
  );
  const conflicting = rustErrors();
  conflicting.add('Rejection', operation('save', { 409: ['CONFLICT'] }), false);
  conflicting.add('Rejection', operation('lookup', { 410: ['CONFLICT'] }), true);
  assert.throws(() => conflicting.render(rustModels()), /Conflicting Rust status/u);
});
