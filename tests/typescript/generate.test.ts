import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generateClient } from '../../src/index.ts';
import type {
  CallOptions,
  Client,
  createClient,
  HttpResponse,
  InvalidResponse,
  OperationInput,
  ResponseInput,
} from '../../src/typescript/runtime.ts';

type SdkModule = { createClient: typeof createClient };
type CheckedResult<Body = unknown> = HttpResponse<string, Body> | InvalidResponse;
type Checked<Body = unknown> = (
  client: Client,
  input: OperationInput,
  options?: CallOptions,
) => Promise<CheckedResult<Body>>;
type Decode = (input: ResponseInput) => CheckedResult;

const run = promisify(execFile);
const compiler = fileURLToPath(import.meta.resolve('typescript/bin/tsc'));
const baseUrl = new URL('https://client.invalid/sdk');
const jsonMedia = 'application/json';
const otherJsonMedia = 'application/vnd.fixture+json';

async function temporaryWorkspace(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'openapi-client-test-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'package.json'), '{"type":"module"}\n');
  return directory;
}

async function importClient<Module extends SdkModule>(output: string): Promise<Module> {
  return (await import(pathToFileURL(join(output, 'index.ts')).href)) as Module;
}

async function listFiles(directory: string) {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile() === true)
    .map((entry) => join(entry.parentPath, entry.name).slice(directory.length + 1))
    .sort();
}

function assertHttp(
  result: CheckedResult,
  status: number,
  variant: string,
  mediaType: string | undefined,
  body: unknown,
) {
  assert.ok(result.kind === 'http');
  assert.equal(result.status, status);
  assert.equal(result.variant, variant);
  assert.equal(result.mediaType, mediaType);
  assert.deepEqual(result.body, body);
}

function assertInvalid(result: CheckedResult, status: number, reason: InvalidResponse['reason']) {
  assert.ok(result.kind === 'invalid-response');
  assert.equal(result.status, status);
  assert.equal(result.reason, reason);
  assert.equal(Object.hasOwn(result, 'body'), false);
}

function protocolFixture() {
  return {
    openapi: '3.1.0',
    info: { title: 'Protocol fixture', version: '1.0.0' },
    servers: [{ url: 'https://spec-server.invalid' }],
    paths: {
      '/items/{itemId}': {
        parameters: [{ in: 'path', name: 'itemId', required: true, schema: { type: 'string' } }],
        post: {
          operationId: 'inspectItem',
          parameters: [
            {
              in: 'query',
              name: 'tags',
              schema: { type: 'array', items: { type: 'string' } },
            },
            { in: 'query', name: 'enabled', schema: { type: 'boolean' } },
            { in: 'query', name: 'offset', schema: { type: 'integer' } },
            { in: 'header', name: 'X-Fixture', schema: { type: 'string' } },
          ],
          requestBody: {
            required: true,
            content: { [jsonMedia]: { schema: { type: 'object' } } },
          },
          responses: {
            200: {
              description: 'Exact match for several media types',
              content: {
                'application/octet-stream': {},
                [jsonMedia]: {
                  schema: { $ref: '#/components/schemas/DistinctValues' },
                },
                [otherJsonMedia]: { schema: { type: 'boolean' } },
                'text/event-stream': {},
              },
            },
            201: {
              description: 'Another exact response with the same component schema',
              content: {
                [jsonMedia]: { schema: { $ref: '#/components/schemas/DistinctValues' } },
              },
            },
            204: { description: 'No content' },
            '2XX': {
              description: 'Range',
              content: { [jsonMedia]: { schema: { const: 'range' } } },
            },
            '3XX': {
              description: 'Text or bodyless redirection',
              content: { 'text/plain': { schema: { type: 'string' } } },
            },
            default: {
              description: 'Fallback',
              content: { [jsonMedia]: { schema: { const: 'fallback' } } },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        DistinctValues: {
          type: 'array',
          items: {
            type: 'object',
            properties: { value: { type: 'integer' } },
            required: ['value'],
            additionalProperties: false,
          },
          uniqueItems: true,
        },
      },
    },
  };
}

void test('exports schema maps with no keys when the document has no schema components', async (context) => {
  const workspace = await temporaryWorkspace(context);
  const input = join(workspace, 'inline.json');
  const output = join(workspace, 'client');
  await writeFile(
    input,
    JSON.stringify({
      openapi: '3.1.0',
      info: { title: 'Inline schemas', version: '1.0.0' },
      paths: {
        '/health': {
          post: {
            operationId: 'refreshHealth',
            responses: { 204: { description: 'Refresh complete' } },
          },
          get: {
            operationId: 'getHealth',
            responses: {
              200: {
                description: 'Health status',
                content: { [jsonMedia]: { schema: { const: 'ok' } } },
              },
            },
          },
        },
      },
    }),
  );
  assert.equal(await generateClient({ input, output }), 2);
  const schemas = await readFile(join(output, 'schemas.ts'), 'utf8');
  assert.match(schemas, /^export type Schemas = Record<never, never>;$/mu);

  const typeProbe = join(workspace, 'types.ts');
  await writeFile(
    typeProbe,
    `
import { getHealth, type Client, type RequestSchemas, type Schemas } from './client/index.js';
import type { OperationIdByRoute } from './client/types.js';

export const read: OperationIdByRoute['GET']['/health'] = 'getHealth';
export const write: OperationIdByRoute['POST']['/health'] = 'refreshHealth';
// @ts-expect-error The same path under a different method is a separate operation.
export const wrongMethod: OperationIdByRoute['POST']['/health'] = 'getHealth';

type NoKeys<Keys extends never> = Keys;
export type ResponseSchemaKeys = NoKeys<keyof Schemas>;
export type RequestSchemaKeys = NoKeys<keyof RequestSchemas>;

export async function health(client: Client): Promise<'ok' | undefined> {
  const result = await getHealth(client, {});
  return result.kind === 'http' ? result.body : undefined;
}
`,
  );
  await run(process.execPath, [
    compiler,
    '--ignoreConfig',
    '--noEmit',
    '--strict',
    '--exactOptionalPropertyTypes',
    '--skipLibCheck',
    '--module',
    'nodenext',
    '--lib',
    'es2024,dom,dom.iterable',
    typeProbe,
  ]);
});

void test('emits deterministic artifacts and checks responses by status and media type', async (context) => {
  const workspace = await temporaryWorkspace(context);
  const input = join(workspace, 'protocol.json');
  const output = join(workspace, 'client-a');
  const secondOutput = join(workspace, 'client-b');
  await writeFile(input, JSON.stringify(protocolFixture()));
  assert.equal(await generateClient({ input, output }), 1);
  assert.equal(await generateClient({ input, output: secondOutput }), 1);

  const files = await listFiles(output);
  assert.deepEqual(await listFiles(secondOutput), files);
  for (const file of ['index.ts', 'runtime.ts', 'schemas.ts', 'operations/inspectItem.ts']) {
    assert.equal(files.includes(file), true, file);
  }
  for (const file of ['raw/inspectItem.js', 'operations.d.ts', 'types.d.ts']) {
    assert.ok(files.includes(file), file);
  }
  const validator = files.find(
    (file) => /^validators\/_validate_[a-f0-9]{64}\.mjs$/u.test(file) === true,
  );
  assert.ok(validator !== undefined);
  assert.ok(files.includes(validator.replace(/\.mjs$/u, '.d.mts')));
  for (const file of files) {
    const bytes = await readFile(join(output, file));
    assert.deepEqual(bytes, await readFile(join(secondOutput, file)), file);
    assert.equal(bytes.includes('https://spec-server.invalid'), false, file);
  }
  const operation = await readFile(join(output, 'operations', 'inspectItem.ts'), 'utf8');
  assert.doesNotMatch(operation, /\bJsonHttp\b|\bkind: ['"]http['"]/u);
  assert.match(operation, /HttpResponse<200, Schemas\["DistinctValues"\]>/u);
  assert.match(operation, /HttpResponse<201, Schemas\["DistinctValues"\]>/u);
  assert.match(operation, /HttpResponse<200, boolean, "application\/vnd\.fixture\+json">/u);
  assert.match(operation, /HttpResponse<200, Blob, "application\/octet-stream">/u);
  assert.match(operation, /HttpResponse<200, Response, "text\/event-stream">/u);
  assert.match(operation, /HttpResponse<204, undefined, undefined>/u);
  assert.match(operation, /HttpResponse<"2XX", "range">/u);
  assert.match(operation, /HttpResponse<"3XX", string, "text\/plain">/u);
  assert.match(operation, /HttpResponse<"default", "fallback">/u);

  const typeProbe = join(workspace, 'types.ts');
  await writeFile(
    typeProbe,
    `
import { createClient, decodeInspectItemResponse, inspectItem, type HttpResponse, type InspectItemResult, type ResponseInput } from './client-a/index.js';
import { decodeInspectItemResponse as decodeOperation } from './client-a/operations/inspectItem.js';
import type { HttpResponse as RuntimeHttpResponse } from './client-a/runtime.js';
// @ts-expect-error The former JSON-specific helper is no longer exported.
import type { JsonHttp } from './client-a/index.js';
const client = createClient({ baseUrl: 'https://fixture.invalid' });
void inspectItem(client, { path: { itemId: 'item' }, body: {} });
// @ts-expect-error The input path is required by the contract.
void inspectItem(client, { body: {} });
const decode: (input: ResponseInput) => InspectItemResult = decodeInspectItemResponse;
const operationDecode: typeof decode = decodeOperation;
const responseInput = { status: 200, headers: new Headers(), mediaType: 'application/json', body: [] };
check(operationDecode(responseInput), 200);
// @ts-expect-error The bodyless representation still requires an explicit body value.
decode({ status: 204, headers: new Headers(), mediaType: undefined });

export function check(result: InspectItemResult, statusFromWire: number) {
  if (result.kind !== 'http') return;
  const broadResponse: RuntimeHttpResponse = result;
  if (result.variant === '200' && result.mediaType === 'application/vnd.fixture+json') {
    const response: HttpResponse<200, boolean, 'application/vnd.fixture+json'> = result;
    const status: 200 = result.status;
    const body: boolean = response.body;
    // @ts-expect-error The selected media type cannot carry the array body.
    const array: readonly unknown[] = result.body;
    return { status, body, array };
  }
  if (result.variant === '200' && result.mediaType === 'application/octet-stream') {
    const response: HttpResponse<200, Blob, 'application/octet-stream'> = result;
    return response.body.arrayBuffer();
  }
  if (result.variant === '200' && result.mediaType === 'text/event-stream') {
    const response: HttpResponse<200, Response, 'text/event-stream'> = result;
    return response.body.body;
  }
  if (result.variant === '2XX' && result.mediaType === 'application/json') {
    const response: HttpResponse<'2XX', 'range'> = result;
    const status: number = response.status;
    // @ts-expect-error A range does not identify a single numeric status.
    const exact: 200 = result.status;
    return { status, exact, body: response.body };
  }
  if (result.variant === '2XX' && result.mediaType === undefined) {
    const status: 204 | 205 = result.status;
    const allowed: readonly (typeof result.status)[] = [204, 205];
    const body: undefined = result.body;
    return { status, allowed, body };
  }
  if (result.variant === '3XX' && result.mediaType === 'text/plain') {
    const response: HttpResponse<'3XX', string, 'text/plain'> = result;
    return response.body;
  }
  if (result.variant === '3XX' && result.mediaType === undefined) {
    const status: 304 = result.status;
    const body: undefined = result.body;
    return { status, body };
  }
  if (result.variant === 'default' && result.mediaType === 'application/json') {
    const response: HttpResponse<'default', 'fallback'> = result;
    const status: number = response.status;
    return { status, body: response.body };
  }
  if (result.variant === 'default' && result.mediaType === undefined) {
    const status: typeof result.status = statusFromWire;
    const body: undefined = result.body;
    return { status, body };
  }
  if (result.variant === '204') {
    const status: 204 = result.status;
    const body: undefined = result.body;
    const mediaType: undefined = result.mediaType;
    return { status, body, mediaType };
  }
  return broadResponse;
}
`,
  );
  await run(process.execPath, [
    compiler,
    '--ignoreConfig',
    '--noEmit',
    '--strict',
    '--exactOptionalPropertyTypes',
    '--skipLibCheck',
    '--module',
    'nodenext',
    '--lib',
    'es2024,dom,dom.iterable',
    typeProbe,
  ]);

  const { createClient, inspectItem } = await importClient<SdkModule & { inspectItem: Checked }>(
    output,
  );
  const args = {
    path: { itemId: 'item /?#' },
    query: { tags: ['a&b', 'c d'], enabled: false, offset: 0 },
    headers: { 'X-Fixture': 'route-value' },
    body: { probe: true },
  };
  const signal = new AbortController().signal;
  const clientFor = (response: Response) =>
    createClient({
      baseUrl,
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        assert.equal(url.origin, baseUrl.origin);
        assert.equal(url.pathname, '/sdk/items/item%20%2F%3F%23');
        assert.deepEqual(url.searchParams.getAll('tags'), ['a&b', 'c d']);
        assert.equal(url.searchParams.get('enabled'), 'false');
        assert.equal(url.searchParams.get('offset'), '0');
        assert.equal(request.method, 'POST');
        assert.equal(request.headers.get('x-fixture'), 'route-value');
        assert.equal(request.headers.get('x-trace'), 'fixture-trace');
        assert.equal(request.headers.get('content-type'), jsonMedia);
        assert.deepEqual(await request.json(), args.body);
        return response;
      },
    });
  const inspect = (response: Response) =>
    inspectItem(clientFor(response), args, { signal, headers: { 'X-Trace': 'fixture-trace' } });

  const distinct = [{ value: 1 }, { value: 2 }];
  const exact = await inspect(
    Response.json(distinct, { headers: { 'Content-Type': 'Application/JSON; charset=UTF-8' } }),
  );
  assertHttp(exact, 200, '200', jsonMedia, distinct);
  const vendor = await inspect(
    Response.json(false, { headers: { 'Content-Type': otherJsonMedia } }),
  );
  assertHttp(vendor, 200, '200', otherJsonMedia, false);
  const range = await inspect(Response.json('range', { status: 213 }));
  assertHttp(range, 213, '2XX', jsonMedia, 'range');
  const redirection = await inspect(new Response('redirect', { status: 301 }));
  assertHttp(redirection, 301, '3XX', 'text/plain', 'redirect');
  const fallback = await inspect(Response.json('fallback', { status: 418 }));
  assertHttp(fallback, 418, 'default', jsonMedia, 'fallback');
  const empty = await inspect(new Response(null, { status: 204 }));
  assertHttp(empty, 204, '204', undefined, undefined);
  const emptyRange = await inspect(new Response(null, { status: 205 }));
  assertHttp(emptyRange, 205, '2XX', undefined, undefined);
  const notModified = await inspect(new Response(null, { status: 304 }));
  assertHttp(notModified, 304, '3XX', undefined, undefined);
  const duplicate = await inspect(Response.json([{ value: 1 }, { value: 1 }]));
  assertInvalid(duplicate, 200, 'schema');
  const wrongSchema = await inspect(
    Response.json(distinct, { headers: { 'Content-Type': otherJsonMedia } }),
  );
  assertInvalid(wrongSchema, 200, 'schema');
  assertInvalid(await inspect(new Response('true')), 200, 'media-type');
  assertInvalid(
    await inspect(new Response('{', { headers: { 'Content-Type': jsonMedia } })),
    200,
    'json',
  );

  const transportError = new Error('injected transport failure');
  const transportAbort = new AbortController();
  const brokenClient = createClient({
    baseUrl,
    fetch: (input, init) => {
      const request = new Request(input, init);
      assert.equal(request.signal.aborted, false);
      transportAbort.abort(transportError);
      assert.equal(request.signal.aborted, true);
      assert.equal(request.signal.reason, transportError);
      return Promise.reject(transportError);
    },
  });
  await assert.rejects(
    inspectItem(brokenClient, args, { signal: transportAbort.signal }),
    (error) => error === transportError,
  );
});

void test('decodes an already-read response without transport or stream access', async (context) => {
  const workspace = await temporaryWorkspace(context);
  const input = join(workspace, 'protocol.json');
  const output = join(workspace, 'client');
  const fixture = protocolFixture();
  Object.assign(fixture.paths, {
    '/empty': {
      get: { operationId: 'readEmpty', responses: { 200: { description: 'No content' } } },
      head: { operationId: 'readHead', responses: { 200: { description: 'Headers only' } } },
    },
  });
  await writeFile(input, JSON.stringify(fixture));
  await generateClient({ input, output });
  const { decodeInspectItemResponse, decodeReadEmptyResponse, decodeReadHeadResponse } =
    await importClient<
      SdkModule & {
        decodeInspectItemResponse: Decode;
        decodeReadEmptyResponse: Decode;
        decodeReadHeadResponse: Decode;
      }
    >(output);
  const headers = new Headers({ 'Content-Type': 'text/html', 'X-Trace': 'same headers' });
  const decode = (status: number, mediaType: string | undefined, body: unknown) =>
    decodeInspectItemResponse({ status, headers, mediaType, body });

  const distinct = Object.freeze([Object.freeze({ value: 1 }), Object.freeze({ value: 2 })]);
  const exact = decode(200, 'Application/JSON; charset=UTF-8', distinct);
  assertHttp(exact, 200, '200', jsonMedia, distinct);
  assert.equal(exact.headers, headers);
  assert.ok(exact.kind === 'http');
  assert.equal(exact.body, distinct);
  assertHttp(decode(200, otherJsonMedia, false), 200, '200', otherJsonMedia, false);
  assertHttp(decode(213, jsonMedia, 'range'), 213, '2XX', jsonMedia, 'range');
  assertHttp(decode(301, 'text/plain', 'redirect'), 301, '3XX', 'text/plain', 'redirect');
  assertHttp(decode(418, jsonMedia, 'fallback'), 418, 'default', jsonMedia, 'fallback');
  assertHttp(decode(204, undefined, undefined), 204, '204', undefined, undefined);
  assertHttp(decode(205, undefined, undefined), 205, '2XX', undefined, undefined);
  assertHttp(decode(304, undefined, undefined), 304, '3XX', undefined, undefined);
  assertHttp(decode(101, undefined, undefined), 101, 'default', undefined, undefined);

  assertInvalid(decode(200, jsonMedia, 'range'), 200, 'schema');
  assertInvalid(decode(200, jsonMedia, [{ value: 1 }, { value: 1 }]), 200, 'schema');
  assertInvalid(decode(200, 'text/html', distinct), 200, 'media-type');
  assertInvalid(decode(200, undefined, undefined), 200, 'media-type');
  assertInvalid(decode(200, jsonMedia, undefined), 200, 'schema');
  assertInvalid(decode(204, undefined, null), 204, 'unexpected-body');
  assertInvalid(decode(205, jsonMedia, undefined), 205, 'media-type');
  assertInvalid(decode(301, 'text/plain', 4), 301, 'schema');
  for (const status of [0, 200.5, 600, Number.NaN]) {
    assertInvalid(decode(status, jsonMedia, 'fallback'), status, 'status');
  }
  const empty = { status: 200, headers, mediaType: undefined, body: undefined };
  for (const decodeEmpty of [decodeReadEmptyResponse, decodeReadHeadResponse]) {
    assertHttp(decodeEmpty(empty), 200, '200', undefined, undefined);
    assertInvalid(decodeEmpty({ ...empty, status: 404 }), 404, 'status');
    assertInvalid(decodeEmpty({ ...empty, body: '' }), 200, 'unexpected-body');
  }

  const binaryMedia = 'application/octet-stream';
  const blob = new Blob([Uint8Array.of(0, 127, 255)]);
  assertHttp(decode(200, binaryMedia, blob), 200, '200', binaryMedia, blob);
  assertInvalid(decode(200, binaryMedia, Uint8Array.of(0)), 200, 'schema');

  const streamMedia = 'text/event-stream';
  const streaming = new Response(
    new ReadableStream<Uint8Array>(
      {
        pull() {
          assert.fail('decoding must not pull the stream');
        },
        cancel() {
          assert.fail('decoding must not cancel the stream');
        },
      },
      { highWaterMark: 0 },
    ),
  );
  const stream = decode(200, streamMedia, streaming);
  assertHttp(stream, 200, '200', streamMedia, streaming);
  assert.ok(stream.kind === 'http');
  assert.equal(stream.body, streaming);
  assert.equal(streaming.bodyUsed, false);
  assert.equal(streaming.body?.locked, false);
  assertInvalid(decode(200, streamMedia, 'event: heartbeat'), 200, 'schema');
});

void test('pure and checked responses use native binary and stream brands independent of prototypes', async (context) => {
  const workspace = await temporaryWorkspace(context);
  const input = join(workspace, 'protocol.json');
  const output = join(workspace, 'client');
  await writeFile(input, JSON.stringify(protocolFixture()));
  await generateClient({ input, output });
  const { createClient, decodeInspectItemResponse, inspectItem } = await importClient<
    SdkModule & { decodeInspectItemResponse: Decode; inspectItem: Checked }
  >(output);
  const binaryMedia = 'application/octet-stream';
  const streamMedia = 'text/event-stream';
  const blob = new Blob(['fixture']);
  Object.setPrototypeOf(blob, null);
  const stream = new ReadableStream<Uint8Array>(
    {
      pull() {
        assert.fail('brand validation must not pull the stream');
      },
      cancel() {
        assert.fail('brand validation must not cancel the stream');
      },
    },
    { highWaterMark: 0 },
  );
  const response = new Response(stream, { headers: { 'Content-Type': streamMedia } });
  // Retain the native methods but detach the prototype chain, as in another realm.
  Object.setPrototypeOf(
    response,
    Object.create(null, Object.getOwnPropertyDescriptors(Response.prototype)),
  );
  assert.equal(blob instanceof Blob, false);
  assert.equal(response instanceof Response, false);

  const blobImpostor = { [Symbol.toStringTag]: 'Blob', size: 7, type: binaryMedia };
  const responseImpostor = {
    [Symbol.toStringTag]: 'Response',
    status: 200,
    headers: response.headers,
    bodyUsed: true,
  };
  const decode = (mediaType: string, body: unknown) =>
    decodeInspectItemResponse({ status: 200, headers: response.headers, mediaType, body });
  const checked = (wire: Response) =>
    inspectItem(createClient({ baseUrl, fetch: async () => wire }), {
      path: { itemId: 'item1' },
      body: {},
    });
  const binaryWire = (value: Blob) => {
    const wire = new Response(undefined, { headers: { 'Content-Type': binaryMedia } });
    wire.blob = async () => value;
    return wire;
  };

  for (const result of [decode(binaryMedia, blob), await checked(binaryWire(blob))]) {
    assertHttp(result, 200, '200', binaryMedia, blob);
    assert.ok(result.kind === 'http');
    assert.equal(result.body, blob);
  }
  for (const result of [decode(streamMedia, response), await checked(response)]) {
    assertHttp(result, 200, '200', streamMedia, response);
    assert.ok(result.kind === 'http');
    assert.equal(result.body, response);
  }
  assert.equal(response.bodyUsed, false);
  assert.equal(stream.locked, false);
  assertInvalid(decode(binaryMedia, blobImpostor), 200, 'schema');
  assertInvalid(decode(streamMedia, responseImpostor), 200, 'schema');
  assertInvalid(decode(binaryMedia, Object.create(Blob.prototype)), 200, 'schema');
  assertInvalid(decode(streamMedia, Object.create(Response.prototype)), 200, 'schema');
  assertInvalid(await checked(binaryWire(blobImpostor as unknown as Blob)), 200, 'schema');
  assertInvalid(await checked(responseImpostor as unknown as Response), 200, 'schema');
});

// SDK-SCN-002
void test('refuses to overwrite a populated directory and fails on unknown schema keywords', async (context) => {
  const workspace = await temporaryWorkspace(context);
  const output = join(workspace, 'output');
  const input = join(workspace, 'protocol.json');
  const fixture = protocolFixture();
  await writeFile(input, JSON.stringify(fixture));
  await assert.rejects(
    generateClient({ input, output: workspace }),
    /Output directory must be empty/,
  );

  Object.assign(fixture.components.schemas.DistinctValues, { unsupportedAssertion: true });
  await writeFile(input, JSON.stringify(fixture));
  await assert.rejects(generateClient({ input, output }), (error) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /unsupportedAssertion/);
    assert.match(error.message, /#\/components\/schemas\/DistinctValues/);
    assert.match(error.message, /inspectItem/);
    return true;
  });
  assert.deepEqual((await readdir(workspace)).sort(), ['package.json', 'protocol.json']);
});
