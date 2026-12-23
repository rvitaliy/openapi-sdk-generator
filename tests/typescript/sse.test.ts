import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { generateClient } from '../../src/index.ts';

const variant = (event: string, schema: string) => ({
  type: 'object',
  required: ['event', 'data'],
  properties: {
    event: { type: 'string', const: event },
    data: {
      type: 'string',
      contentMediaType: 'application/json',
      contentSchema: { $ref: `#/components/schemas/${schema}` },
    },
  },
});
const hint = variant('update', 'Hint');
const itemSchema = { oneOf: [hint, variant('tick', 'Signal')] };

async function workspace(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'openapi-stream-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, 'openapi.json');
  const output = join(directory, 'client');
  const generate = async (
    representation: object,
    media = 'text/event-stream',
    openapi = '3.2.1',
  ) => {
    const response = { description: 'Live', content: { [media]: representation } };
    await writeFile(
      input,
      JSON.stringify({
        openapi,
        paths: { '/feed': { get: { operationId: 'readFeed', responses: { 200: response } } } },
        components: {
          schemas: {
            Hint: {
              type: 'object',
              properties: {
                revision: { type: 'integer', minimum: 1 },
                password: { type: 'string', writeOnly: true },
              },
              required: ['revision', 'password'],
              additionalProperties: false,
            },
            Signal: { type: 'object', additionalProperties: false },
          },
        },
      }),
    );
    await generateClient({ input, output });
  };
  return { directory, output, generate };
}

void test('decodes named JSON events with projected component validators and leaves the stream untouched', async (context) => {
  const { output, generate } = await workspace(context);
  await generate({ itemSchema });
  const {
    decodeReadFeedEvent,
    decodeReadFeedResponse,
  }: {
    decodeReadFeedEvent: (event: string, data: unknown) => unknown;
    decodeReadFeedResponse: (input: object) => { body?: unknown };
  } = await import(pathToFileURL(join(output, 'operations', 'readFeed.js')).href);
  assert.deepEqual(decodeReadFeedEvent('update', '{"revision":\n1}'), {
    event: 'update',
    data: { revision: 1 },
  });
  assert.deepEqual(decodeReadFeedEvent('tick', '{}'), { event: 'tick', data: {} });
  for (const data of [
    '{',
    '{}',
    'null',
    1,
    { revision: 1 },
    '{"revision":0}',
    '{"revision":1,"password":"x"}',
  ]) {
    assert.equal(decodeReadFeedEvent('update', data), null);
  }
  assert.equal(decodeReadFeedEvent('unknown', '{}'), null);
  assert.equal(decodeReadFeedEvent('tick', '{"revision":1}'), null);
  const body = new Response('event: tick\ndata: {}\n\n');
  const response = decodeReadFeedResponse({
    status: 200,
    mediaType: 'text/event-stream',
    headers: body.headers,
    body,
  });
  assert.equal(response.body, body);
  assert.equal(body.bodyUsed, false);
  assert.equal(body.body?.locked, false);
});

void test('rejects unsupported or ambiguous streaming schemas before publication', async (context) => {
  const { directory, generate } = await workspace(context);
  await assert.rejects(
    generate({ itemSchema }, 'application/json'),
    /Unsupported OpenAPI field itemSchema/u,
  );
  await assert.rejects(
    generate({ itemSchema }, 'text/event-stream', '3.1.0'),
    /Unsupported OpenAPI field itemSchema/u,
  );
  await assert.rejects(
    generate({ itemSchema, schema: { type: 'string' } }),
    /Expected SSE itemSchema alone/u,
  );
  for (const oneOf of [
    [],
    [hint, hint],
    [variant('broken', 'Missing')],
    [{ ...hint, required: ['event'] }],
    [
      {
        ...hint,
        properties: {
          ...hint.properties,
          data: { ...hint.properties.data, contentMediaType: 'text/plain' },
        },
      },
    ],
    [
      {
        ...hint,
        properties: { ...hint.properties, data: { ...hint.properties.data, maxLength: 10 } },
      },
    ],
  ]) {
    await assert.rejects(
      generate({ itemSchema: { oneOf } }),
      /itemSchema\/oneOf.*operationId: readFeed/u,
    );
  }
  assert.deepEqual(await readdir(directory), ['openapi.json']);
});
