import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { generateClient } from '../../src/index.ts';
import type {
  CallOptions,
  Client,
  createClient,
  HttpResponse,
  InvalidResponse,
  OperationInput,
} from '../../src/typescript/runtime.ts';

type Operation<T> = (client: Client, input: OperationInput, options?: CallOptions) => Promise<T>;
type Checked = Operation<HttpResponse | InvalidResponse>;

const json = 'application/json';
const stream = 'text/event-stream';
const binary = 'application/octet-stream';
const observation = {
  description: 'Observation',
  content: {
    [json]: {
      schema: {
        type: 'object',
        required: ['captured'],
        additionalProperties: false,
        properties: { captured: { type: 'string', format: 'date-time' } },
      },
    },
  },
};
const document = {
  openapi: '3.1.0',
  info: { title: 'Telescope', version: '1' },
  paths: {
    '/sky': {
      post: {
        operationId: 'observe',
        parameters: [{ in: 'header', name: 'X-Lens', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, content: { [json]: { schema: { type: 'string' } } } },
        responses: {
          200: observation,
          201: observation,
          409: { description: 'Busy', content: { [json]: { schema: { const: 'busy' } } } },
        },
      },
    },
    '/sky/{star}': {
      get: {
        operationId: 'readSky',
        parameters: [{ in: 'path', name: 'star', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Feed or image', content: { [stream]: {}, [binary]: {} } },
        },
      },
    },
  },
};

void test('generated Fetch transport', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'telescope-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, 'sky.json');
  const output = join(dir, 'client');
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  await writeFile(input, JSON.stringify(document));
  await generateClient({ input, output });
  const sdk = (await import(pathToFileURL(join(output, 'index.ts')).href)) as {
    createClient: typeof createClient;
    observe: Checked;
    observeRaw: Operation<Response>;
    readSky: Checked;
  };
  const baseUrl = 'https://sky.invalid/lab';
  const target = { body: 'Vega', headers: { 'X-Lens': 'wide' } };
  const clientFor = (response: Response) =>
    sdk.createClient({ baseUrl, fetch: async () => response });

  await t.test(
    'serializes JSON and validates both variants of a shared response type',
    async () => {
      const source = await readFile(join(output, 'operations', 'observe.ts'), 'utf8');
      assert.match(source, /^type Response200Body = /mu);
      assert.match(source, /HttpResponse<200, Response200Body>/u);
      assert.match(source, /HttpResponse<201, Response200Body>/u);
      assert.equal(source.match(/readonly "captured": string;/gu)?.length, 1);
      const body = { captured: '2024-02-29T18:35:10.123456Z' };
      for (const status of [200, 201]) {
        const client = sdk.createClient({
          baseUrl,
          fetch: async (url, init) => {
            const request = new Request(url, init);
            assert.equal(request.url, baseUrl + '/sky');
            assert.equal(request.method, 'POST');
            assert.equal(request.headers.get('x-lens'), 'wide');
            assert.equal(request.headers.get('x-filter'), 'red');
            assert.equal(request.headers.get('content-type'), json);
            assert.equal(await request.json(), target.body);
            return Response.json(body, { status });
          },
        });
        const result = await sdk.observe(client, target, { headers: { 'X-Filter': 'red' } });
        assert.equal(result.kind, 'http');
        assert.equal(result.status, status);
        assert.equal(result.variant, String(status));
        assert.equal(result.mediaType, json);
        assert.deepEqual(result.body, body);
      }
      for (const invalid of [{ captured: '2023-02-29T18:35:10Z' }, { ...body, extra: true }]) {
        const result = await sdk.observe(
          clientFor(Response.json(invalid, { status: 201 })),
          target,
        );
        assert.equal(result.kind, 'invalid-response');
        assert.equal(result.reason, 'schema');
        assert.equal(Object.hasOwn(result, 'body'), false);
      }
    },
  );

  await t.test('distinguishes declared errors, unexpected statuses and raw responses', async () => {
    const busy = await sdk.observe(clientFor(Response.json('busy', { status: 409 })), target);
    assert.equal(busy.kind, 'http');
    assert.equal(busy.status, 409);
    assert.equal(busy.variant, '409');
    assert.equal(busy.body, 'busy');
    const raw = new Response('offline', { status: 503, headers: { 'Retry-After': '60' } });
    assert.equal(await sdk.observeRaw(clientFor(raw), target), raw);
    assert.equal(raw.bodyUsed, false);
    const result = await sdk.observe(clientFor(raw), target);
    assert.equal(result.kind, 'invalid-response');
    assert.equal(result.status, 503);
    assert.equal(result.reason, 'status');
    assert.equal(result.headers.get('retry-after'), '60');
  });

  await t.test('leaves event streams unread and preserves binary bytes and headers', async () => {
    const read = (response: Response) => {
      const client = sdk.createClient({
        baseUrl,
        fetch: async (url, init) => {
          const request = new Request(url, init);
          assert.equal(request.method, 'GET');
          assert.equal(request.url, baseUrl + '/sky/Alpha%20Lyrae');
          return response;
        },
      });
      return sdk.readSky(client, { path: { star: 'Alpha Lyrae' } });
    };
    const event = 'data: visible\n\n';
    const feed = new Response(event, { headers: { 'Content-Type': stream } });
    const live = await read(feed);
    assert.equal(live.kind, 'http');
    assert.equal(live.status, 200);
    assert.equal(live.mediaType, stream);
    assert.equal(live.body, feed);
    assert.equal(feed.bodyUsed, false);
    assert.equal(await feed.text(), event);
    const bytes = Uint8Array.of(255, 0, 128, 42);
    const image = await read(
      new Response(bytes, { headers: { 'Content-Type': binary, ETag: '"v2"' } }),
    );
    assert.equal(image.kind, 'http');
    assert.equal(image.status, 200);
    assert.equal(image.mediaType, binary);
    assert.equal(image.headers.get('etag'), '"v2"');
    assert.ok(image.body instanceof Blob);
    assert.deepEqual(new Uint8Array(await image.body.arrayBuffer()), bytes);
  });
});
