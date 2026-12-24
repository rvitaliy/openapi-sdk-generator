import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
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
const form = 'application/x-www-form-urlencoded';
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
    '/filters': {
      post: {
        operationId: 'saveFilter',
        parameters: [{ in: 'query', name: 'scope', schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: { [form]: { schema: { $ref: '#/components/schemas/Filter' } } },
        },
        responses: { 200: observation },
      },
    },
    '/selection': {
      post: {
        operationId: 'selectFilter',
        requestBody: {
          required: true,
          content: { [form]: { schema: { $ref: '#/components/schemas/Selection' } } },
        },
        responses: { 200: observation },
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
  components: {
    schemas: {
      Filter: {
        type: 'object',
        additionalProperties: false,
        required: ['mode', 'sky + α', 'id'],
        properties: {
          'sky + α': { $ref: '#/components/schemas/Target' },
          note: { type: 'string' },
          mode: { const: 'save' },
          id: { type: 'string', readOnly: true },
          lens: { enum: ['wide', 'narrow'] },
        },
      },
      Selection: {
        type: 'object',
        additionalProperties: false,
        minProperties: 1,
        maxProperties: 1,
        properties: { note: { type: 'string' }, lens: { type: 'string' } },
      },
      Target: { type: 'string', minLength: 1 },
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
  await generateClient({ input, output, requestBodyGuards: ['saveFilter'] });
  const sdk = (await import(pathToFileURL(join(output, 'index.ts')).href)) as {
    createClient: typeof createClient;
    observe: Checked;
    observeRaw: Operation<Response>;
    readSky: Checked;
    saveFilter: Checked;
    saveFilterRaw: Operation<Response>;
    selectFilter: Checked;
    selectFilterRaw: Operation<Response>;
  };
  const baseUrl = 'https://sky.invalid/lab';
  const target = { body: 'Vega', headers: { 'X-Lens': 'wide' } };
  const clientFor = (response: Response) =>
    sdk.createClient({ baseUrl, fetch: async () => response });

  await t.test(
    'SDK-SCN-033 and SDK-SCN-034: send a form through raw and checked Fetch operations',
    async () => {
      const { isSaveFilterBody }: { isSaveFilterBody: (body: unknown) => boolean } = await import(
        pathToFileURL(join(output, 'operations', 'saveFilter.js')).href
      );
      const body = { note: '', 'sky + α': 'A+B & é=~*%', mode: 'save' };
      const query = { scope: 'night sky' };
      assert.equal(isSaveFilterBody(body), true);
      assert.equal(isSaveFilterBody({ ...body, 'sky + α': '' }), false);
      assert.equal(isSaveFilterBody({ ...body, lens: 'other' }), false);
      assert.equal(isSaveFilterBody({ ...body, extra: 'private' }), false);
      assert.equal(isSaveFilterBody({ ...body, id: 'hidden' }), false);
      const expected = 'mode=save&note=&sky+%2B+%CE%B1=A%2BB+%26+%C3%A9%3D%7E*%25';
      const captured = '2024-02-29T18:35:10Z';
      const client = sdk.createClient({
        baseUrl,
        beforeRequest: ({ serializedBody }) => {
          assert.equal(serializedBody, expected);
        },
        fetch: async (url, init) => {
          const request = new Request(url, init);
          assert.equal(request.method, 'POST');
          assert.equal(request.url, baseUrl + '/filters?scope=night%20sky');
          assert.equal(request.headers.get('content-type'), form);
          assert.equal(await request.text(), expected);
          return Response.json({ captured });
        },
      });
      const result = await sdk.saveFilter(client, { body, query });
      assert.equal(result.kind, 'http');
      assert.deepEqual(result.body, { captured });
      const raw = await sdk.saveFilterRaw(
        client,
        { body: { ...body, id: 'hidden', extra: 'private' }, query },
        { headers: { 'Content-Type': form + '; charset=UTF-8' } },
      );
      assert.equal(raw.bodyUsed, false);
      assert.deepEqual(await raw.json(), { captured });
      const invalid = await sdk.saveFilter(clientFor(Response.json({})), { body });
      assert.equal(invalid.kind, 'invalid-response');
      assert.equal(invalid.reason, 'schema');
    },
  );

  await t.test('SDK-SCN-040: count only the declared fields sent in a form', async () => {
    const client = sdk.createClient({
      baseUrl,
      beforeRequest: () => assert.fail('Unexpected request hook'),
      fetch: async () => assert.fail('Unexpected dispatch'),
    });
    for (const operation of [sdk.selectFilter, sdk.selectFilterRaw]) {
      for (const body of [{}, { extra: 'private' }, { note: 'private', lens: '' }]) {
        await assert.rejects(operation(client, { body }), {
          name: 'TypeError',
          message: 'Invalid number of form fields',
        });
      }
    }
    const valid = sdk.createClient({
      baseUrl,
      fetch: async (url, init) => {
        assert.equal(await new Request(url, init).text(), 'note=');
        return new Response();
      },
    });
    await sdk.selectFilterRaw(valid, { body: { note: '', lens: undefined, extra: 'ignored' } });
  });

  await t.test('SDK-SCN-036: accept only plain records as forms across realms', async () => {
    const body = { mode: 'save', 'sky + α': 'Vega', extra: 'private' };
    const foreign: unknown = runInNewContext('JSON.parse(json)', { json: JSON.stringify(body) });
    const client = sdk.createClient({
      baseUrl,
      fetch: async (url, init) => {
        assert.equal(await new Request(url, init).text(), 'mode=save&sky+%2B+%CE%B1=Vega');
        return new Response();
      },
    });
    await sdk.saveFilterRaw(client, { body: foreign });
    await sdk.saveFilterRaw(client, { body: { __proto__: null, ...body } });
    const unsupported = runInNewContext('[[], new Date(), new (class Filter {})()]') as object[];
    const custom = { __proto__: { __proto__: null, constructor: Object } };
    for (const instance of [...unsupported, [], new Map(), new (class Filter {})(), custom]) {
      await assert.rejects(
        sdk.saveFilterRaw(client, { body: Object.assign(instance, body) }),
        /Expected a form request body/u,
      );
    }
    await assert.rejects(
      sdk.saveFilterRaw(client, { body, query: { scope: foreign } }),
      /Parameter "scope"/u,
    );
  });

  await t.test(
    'SDK-SCN-037: preserve supplementary characters and reject isolated surrogates',
    async () => {
      const body = { mode: 'save', 'sky + α': '🌌' };
      const client = sdk.createClient({
        baseUrl,
        beforeRequest: () => assert.fail('Unexpected request hook'),
        fetch: async () => assert.fail('Unexpected dispatch'),
      });
      for (const operation of [sdk.saveFilter, sdk.saveFilterRaw]) {
        for (const note of ['private\ud800', '\udfffprivate', 'private\ud800🌌']) {
          await assert.rejects(operation(client, { body: { ...body, note } }), {
            name: 'TypeError',
            message: 'Form field "note" must be well-formed Unicode',
          });
        }
      }
      const valid = sdk.createClient({
        baseUrl,
        fetch: async (url, init) => {
          assert.equal(
            await new Request(url, init).text(),
            'mode=save&sky+%2B+%CE%B1=%F0%9F%8C%8C',
          );
          return new Response();
        },
      });
      await sdk.saveFilterRaw(valid, { body });
    },
  );

  await t.test('rejects malformed forms and conflicting headers before dispatch', async () => {
    const client = sdk.createClient({
      baseUrl,
      fetch: async () => assert.fail('Unexpected dispatch'),
    });
    const body = { 'sky + α': 'private', mode: 'save' };
    for (const invalid of [
      undefined,
      null,
      [],
      {},
      { mode: 'save' },
      { ...body, lens: ['private'] },
    ]) {
      await assert.rejects(sdk.saveFilter(client, { body: invalid }), (error: unknown) => {
        assert.ok(error instanceof TypeError);
        assert.doesNotMatch(error.message, /private/u);
        return true;
      });
    }
    for (const value of [json, form + '; charset=latin1', form + ', ' + form]) {
      await assert.rejects(
        sdk.saveFilterRaw(client, { body }, { headers: { 'Content-Type': value } }),
        /application\/x-www-form-urlencoded Content-Type/u,
      );
    }
  });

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
