import assert from 'node:assert/strict';
import { test } from 'node:test';
import { API } from 'typescript/sync';
import {
  cleanValidatorBundle,
  splitValidatorSource,
} from '../../src/typescript/validators-source.ts';

// SDK-SCN-013
void test('links shared bindings without importing shadowed names or schema properties', () => {
  using api = new API();
  const modules = splitValidatorSource(
    api,
    `
    const schema = { helper: "Café 🌌" };
    function helper(data) { return data === schema.helper; }
    function local(helper) { return helper.helper; }
    function validate(data) { return helper(data) || helper(data.name); }
  `,
  );
  assert.equal(modules.get('schema'), 'export const schema = { helper: "Café 🌌" };');
  assert.equal(modules.get('local'), 'export function local(helper) { return helper.helper; }');
  assert.equal(
    modules.get('helper'),
    "import { schema } from 'validator:schema';\nexport function helper(data) { return data === schema.helper; }",
  );
  assert.equal(
    modules.get('validate'),
    "import { helper } from 'validator:helper';\nexport function validate(data) { return helper(data) || helper(data.name); }",
  );
});

// SDK-SCN-013
void test('bundle cleanup preserves Unicode offsets and removes only generated lines', () => {
  using api = new API();
  const kept = [
    'const label = "🌌 Nebulæ";',
    '// keep this comment',
    'import { check } from "./chunk-ABCDEFGH.mjs";',
    'export const validate = () => check(label);',
  ];
  const source = [
    kept[0],
    '// openapi-validator-binding:helper',
    'import "./chunk-ABCDEFGH.mjs";',
    ...kept.slice(1),
  ].join('\n');
  assert.equal(cleanValidatorBundle(api, source), kept.join('\n'));
});
