import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createClient,
  execute,
  executeRaw,
  readResponseBytes,
} from '../../src/typescript/runtime.ts';

const contract = {
  id: 'checkWire',
  method: 'POST',
  path: '/items',
  parameters: [],
  requestBody: { required: true },
  responses: {
    '200': [
      {
        mediaType: 'application/json',
        validate: (body: unknown) =>
          typeof body === 'object' && body !== null && 'ready' in body && body.ready === true,
      },
    ],
  },
};
const call = (options: Omit<Parameters<typeof createClient>[0], 'baseUrl'> = {}) =>
  createClient({ baseUrl: 'https://fixture.invalid', ...options });

void test('a response without declared content accepts an empty stream and rejects the first byte', async () => {
  const empty = { ...contract, responses: { '200': [{}] } };
  const run = (response: Response) =>
    execute(call({ fetch: async () => response }), empty, { body: {} });
  assert.equal((await run(new Response(new Uint8Array(0)))).kind, 'http');
  let canceled = false;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.of(0));
    },
    cancel() {
      canceled = true;
    },
  });
  const invalid = await run(new Response(stream));
  assert.equal(invalid.kind, 'invalid-response');
  assert.equal(invalid.reason, 'unexpected-body');
  assert.equal(canceled, true);
});

void test('hooks inspect the single serialization, apply wire budgets and retain schema validation', async () => {
  let serializations = 0;
  let dispatches = 0;
  const input = {
    body: {
      toJSON() {
        serializations++;
        return 'é';
      },
    },
  };
  const expected = '{"ready":true}';
  const clientFor = (response: Response, limit: number) =>
    call({
      beforeRequest: ({ operationId, request, serializedBody }) => {
        assert.equal(operationId, contract.id);
        assert.equal(serializedBody, '"é"');
        assert.equal(new TextEncoder().encode(serializedBody).length, 4);
        request.headers.set('X-Policy', 'bounded');
      },
      fetch(request) {
        dispatches++;
        assert.equal(new Request(request).headers.get('X-Policy'), 'bounded');
        return Promise.resolve(response);
      },
      readResponseBody(context) {
        return readResponseBytes(context, limit);
      },
    });
  const result = await execute(
    clientFor(Response.json({ ready: true }), expected.length),
    contract,
    input,
  );
  assert.equal(result.kind, 'http');
  assert.deepEqual(result.body, { ready: true });
  const invalid = await execute(clientFor(Response.json({ ready: false }), 100), contract, input);
  assert.equal(invalid.kind, 'invalid-response');
  assert.equal(invalid.reason, 'schema');
  await assert.rejects(
    execute(clientFor(Response.json({ ready: true }), expected.length - 1), contract, input),
    /byte limit/,
  );
  const unread = Response.json({ ready: true });
  assert.equal(await executeRaw(clientFor(unread, 0), contract, input), unread);
  assert.equal(unread.bodyUsed, false);
  assert.equal(serializations, 4);
  assert.equal(dispatches, 4);
  const reason = new Error('request quota');
  await assert.rejects(
    execute(
      call({
        beforeRequest() {
          throw reason;
        },
        fetch() {
          assert.fail('quota must stop dispatch');
        },
      }),
      contract,
      input,
    ),
    (error) => error === reason,
  );
});

void test('abort during a stalled response read cancels the stream and preserves the exact reason', async () => {
  const started = Promise.withResolvers<void>();
  let canceled = false;
  const controller = new AbortController();
  const reason = new Error('deadline reached');
  const response = new Response(
    new ReadableStream({
      cancel() {
        canceled = true;
      },
    }),
    { headers: { 'content-type': 'application/json' } },
  );
  const task = execute(
    call({
      fetch: async () => response,
      async readResponseBody(context) {
        started.resolve();
        return await readResponseBytes(context, 100);
      },
    }),
    contract,
    { body: {} },
    { signal: controller.signal },
  );
  await started.promise;
  controller.abort(reason);
  await assert.rejects(task, (error) => error === reason);
  assert.equal(canceled, true);
  assert.equal(response.body?.locked, false);
});

void test('a chunked response snapshots reusable buffers and preserves underlying failures', async () => {
  const encoded = new TextEncoder().encode('{"ready":true}');
  const buffer = new Uint8Array(1);
  let i = 0;
  const response = new Response(
    new ReadableStream(
      {
        pull(controller) {
          if (i === encoded.length) {
            controller.close();
            return;
          }
          const byte = encoded[i++];
          assert.notEqual(byte, undefined);
          buffer[0] = byte!;
          controller.enqueue(buffer);
        },
      },
      { highWaterMark: 0 },
    ),
    { headers: { 'content-type': 'application/json' } },
  );
  const make = (result: Response) =>
    call({
      fetch: async () => result,
      readResponseBody: (context) => readResponseBytes(context, 100),
    });
  assert.equal((await execute(make(response), contract, { body: {} })).kind, 'http');
  const error = new Error('stream read failed');
  const broken = new Response(
    new ReadableStream({
      start(controller) {
        controller.error(error);
      },
    }),
    { headers: { 'content-type': 'application/json' } },
  );
  await assert.rejects(
    execute(make(broken), contract, { body: {} }),
    (failure) => failure === error,
  );
});

void test('empty chunks consume no byte budget and preserve the order of the body', async () => {
  const empty = new Uint8Array(0);
  const read = (chunks: readonly Uint8Array[], limit: number) => {
    const response = new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      }),
    );
    return readResponseBytes(
      {
        request: new Request('https://fixture.invalid/items'),
        response,
        operationId: contract.id,
      },
      limit,
    );
  };
  assert.deepEqual(await read([empty, empty], 0), empty);
  const chunks = [empty, Uint8Array.of(1), empty, Uint8Array.of(2), empty];
  assert.deepEqual(await read(chunks, 2), Uint8Array.of(1, 2));
  await assert.rejects(read(chunks, 1), /byte limit/);
});

void test('a synchronous beforeRequest dispatches Fetch before the caller yields', async () => {
  const events: string[] = [];
  const response = Response.json({ ready: true });
  const result = executeRaw(
    call({
      beforeRequest() {
        events.push('hook');
      },
      fetch() {
        events.push('fetch');
        return Promise.resolve(response);
      },
    }),
    contract,
    { body: {} },
  );
  assert.deepEqual(events, ['hook', 'fetch']);
  assert.equal(await result, response);
});

void test('the client can delegate an already aborted request to its Fetch implementation', async () => {
  const reason = new Error('cancelled before dispatch');
  const signal = AbortSignal.abort(reason);
  const response = new Response();
  let calls = 0;
  const fetch: typeof globalThis.fetch = async (input) => {
    assert.ok(input instanceof Request);
    assert.equal(input.signal.reason, reason);
    calls++;
    return response;
  };
  await assert.rejects(
    executeRaw(call({ fetch }), contract, { body: {} }, { signal }),
    (error) => error === reason,
  );
  assert.equal(calls, 0);
  assert.equal(
    await executeRaw(call({ fetch, abortBeforeFetch: false }), contract, { body: {} }, { signal }),
    response,
  );
  assert.equal(calls, 1);
});
