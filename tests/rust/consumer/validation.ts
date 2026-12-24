// SDK-SCN-023, SDK-SCN-024, SDK-SCN-025. Compare generated Rust with the original schema.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { generateClient } from '../../../src/index.ts';

const object = (properties: Record<string, unknown>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const event = (tag: string, maximum: number) =>
  object({
    event: { const: tag },
    value: { type: 'integer', minimum: 0, maximum },
  });
const components = {
  schemas: {
    Count: { type: ['integer', 'null'], minimum: 0, maximum: 100 },
    Contact: { type: ['string', 'null'], format: 'email' },
    StationCode: { type: 'string', pattern: '^ST-[0-9]+$' },
    Event: { oneOf: [event('start', 1), event('stop', 5)] },
  },
};
const schema = object({
  details: {
    type: 'array',
    items: object({
      contact: { $ref: '#/components/schemas/Contact' },
      selector: {
        oneOf: [
          { $ref: '#/components/schemas/StationCode' },
          { type: 'string', enum: ['nearest', 'automatic'] },
        ],
      },
      day: { type: 'string', format: 'date' },
      timestamp: { type: 'string', format: 'date-time' },
      source: { type: 'string', format: 'uri' },
      id: { type: 'string', format: 'uuid' },
      code: { type: 'string', pattern: '^\\w{2}-.\\d$' },
      price: { type: 'string', pattern: '\\$[0-9]+' },
      label: { type: 'string', pattern: '^start|🌒|end$' },
      echo: { type: 'string', pattern: '^(?=\\p{Lu})(\\p{L}+)-\\1$' },
    }),
  },
  count: { $ref: '#/components/schemas/Count' },
  elapsed_ms: { type: 'integer', minimum: 0, maximum: 2592000000 },
  title: { type: 'string', minLength: 1, maxLength: 2 },
  samples: {
    type: 'array',
    minItems: 1,
    maxItems: 3,
    uniqueItems: true,
    items: { type: 'integer', exclusiveMinimum: -6, exclusiveMaximum: 6, multipleOf: 2 },
  },
  markers: { type: 'array', uniqueItems: true, items: { $ref: '#/components/schemas/Event' } },
  sizes: {
    type: 'object',
    minProperties: 1,
    maxProperties: 2,
    additionalProperties: { type: 'integer', minimum: 1 },
  },
});
const json = { 'application/json': { schema } };
// ECMAScript accepts "b", but the repetition exceeds the Rust regex compiler's limit.
const unbuildable = { type: 'string', pattern: '^(?:a{4294967296}|b)$' };
assert.match('b', new RegExp(unbuildable.pattern, 'u'));
const document = {
  openapi: '3.1.0',
  info: { title: 'Sample validation', version: '1.0.0' },
  components,
  paths: {
    '/samples': {
      post: {
        operationId: 'sendSamples',
        parameters: [
          {
            in: 'query',
            name: 'channel',
            required: true,
            schema: { type: 'string', minLength: 1, maxLength: 4, pattern: '^[a-z🌒]+$' },
          },
          { in: 'header', name: 'X-Mode', schema: { type: 'string', enum: ['all', 'latest'] } },
          { in: 'header', name: 'X-Date', schema: { type: 'string', format: 'date' } },
          { in: 'header', name: 'X-Probe', schema: unbuildable },
        ],
        requestBody: { required: true, content: json },
        responses: {
          '200': { description: 'Saved', content: json },
          '400': {
            description: 'Probe',
            content: { 'application/json': { schema: object({ probe: unbuildable }) } },
          },
          '409': { description: 'Previous', content: json },
          '410': {
            description: 'Replacement',
            content: {
              'text/plain': { schema: { type: 'string', format: 'uri', pattern: '^https:' } },
            },
          },
          '422': {
            description: 'Reason',
            content: { 'text/plain': { schema: { type: 'string', minLength: 1, maxLength: 2 } } },
          },
        },
      },
    },
  },
};

const detail = {
  contact: 'a+b@example.invalid',
  selector: 'ST-42',
  day: '2024-02-29',
  timestamp: '2024-02-29T23:59:59.123+05:30',
  source: 'https://example.invalid/a%20b?q=1#top',
  id: '01234567-89AB-CDEF-0123-456789ABCDEF',
  code: 'A_-🌒1',
  price: 'cost $12 each',
  label: 'start here',
  echo: 'Ång-Ång',
};
const stringChanges = {
  contact: [null, 'user@EXAMPLE.invalid', 'a..b@example.invalid', 'a@-example.invalid'],
  selector: ['ST-0', 'nearest', 'automatic', 'ST-x', 'unstated', null, 42],
  day: ['2000-02-29', '1900-02-29', '2024-04-31', '2024-00-01', '2024-2-29'],
  timestamp: [
    '2024-01-01t00:00:00z',
    '2024-01-01T23:59:60Z',
    '2024-01-01T18:59:60-0459',
    '2024-01-01T22:59:60Z',
    '2024-01-01T12:00:00.Z',
    '2023-02-29T00:00:00Z',
    '2024-01-01T24:00:00Z',
    '2024-01-01T00:00:00',
    '2024-01-01T00:00:00+24:00',
  ],
  source: [
    'urn:example:item',
    'https://[::1]:8080/',
    'https://name@[v1.a:b]/?q=%20#top',
    'https://[bad]/',
    'http://[::1]:port/',
    'a:b#c#d',
    'a:b%f',
    'https://example.invalid/🌒',
    '/relative',
    'https://example.invalid/%zz',
    'a:b c',
  ],
  id: [detail.id.slice(1), 'g' + detail.id.slice(1)],
  code: ['ab-x1', 'é_-x1', 'ab-x١', 'ab-\n1', 'ab-\u20281', 'ab-x1\n', 'xab-x1'],
  price: ['$0', 'free', '12$', '$x'],
  label: ['the end', 'a🌒b', 'restart', 'ending', 'end\n', ''],
  echo: ['Δ-Δ', 'a-a', 'Δ-Β', 'B2-B2'],
};
// Pin both engines for the single-label domain, leap-second offsets, padded IPv4
// octet and UUID URNs. All other cases must agree with Ajv.
const formatDifferences = [
  { change: { contact: 'x@y' }, ajv: false, rust: true },
  { change: { timestamp: '2024-01-01 00:29:60.5+00:30' }, ajv: true, rust: false },
  { change: { timestamp: '2024-01-01T18:59:60-05' }, ajv: true, rust: false },
  { change: { source: 'http://[::ffff:192.000.2.1]/' }, ajv: true, rust: false },
  { change: { id: 'urn:uuid:' + detail.id }, ajv: true, rust: false },
  { change: { id: 'URN:UUID:' + detail.id }, ajv: true, rust: false },
];
const valid = {
  details: [detail],
  count: 100,
  elapsed_ms: 2592000000,
  title: '🌒a',
  samples: [-4, 0, 4],
  sizes: { north: 1 },
  markers: [
    { event: 'start', value: 1 },
    { event: 'stop', value: 5 },
  ],
};
const changes = {
  details: Object.entries(stringChanges).flatMap(([name, values]) =>
    values.map((value) => [detail, { ...detail, [name]: value }]),
  ),
  count: [null, 0, 1, -1, 101, '50'],
  elapsed_ms: [0, -1, 2592000001, 4294967295],
  title: ['', 'a', '🌒🌕', '🌒🌕🌘'],
  samples: [[], [0], [0, 0], [0, 2, 4, -4], [-6], [6], [1], [-2, 2]],
  sizes: [{}, { a: 1, b: 2 }, { a: 1, b: 2, c: 3 }, { a: 0 }],
  markers: [
    [],
    [{ event: 'start', value: 2 }],
    [{ event: 'stop', value: 2 }],
    [{ event: 'stop', value: 6 }],
    [
      { event: 'start', value: 1 },
      { value: 1, event: 'start' },
    ],
    [{ event: 'other', value: 1 }],
  ],
};
const ajv = new Ajv2020({ strict: false });
addFormats.default(ajv);
const check = ajv.compile({ ...schema, components });
const cases = [
  valid,
  ...Object.entries(changes).flatMap(([name, values]) =>
    values.map((value) => ({ ...valid, [name]: value })),
  ),
];
const comparisons = cases.map((value) => [JSON.stringify(value), check(value)]);
for (const { change, ajv: expected, rust } of formatDifferences) {
  const value = { ...valid, details: [detail, { ...detail, ...change }] };
  assert.equal(check(value), expected, JSON.stringify(change));
  comparisons.push([JSON.stringify(value), rust]);
}
const dir = '.local/rust-validation';
const input = dir + '/contract.json';
await mkdir(dir, { recursive: true });
await writeFile(input, JSON.stringify(document));
await writeFile(dir + '/cases.json', JSON.stringify(comparisons));
for (const transport of ['reqwest', 'portable', 'ureq'] as const) {
  for (const check of [false, true])
    await generateClient({
      input,
      output: dir + '/' + transport,
      target: 'rust',
      rust: { transport, validation: 'strict' },
      check,
    });
}
