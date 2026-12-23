import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { setupServer } from 'msw/node';
import type { HttpHandler } from 'msw/http';
import { generateClient } from '../../src/index.ts';
import type {
  CallOptions,
  Client,
  createClient as createSdkClient,
  HttpResponse,
  InvalidResponse,
  OperationInput,
} from '../../src/typescript/runtime.ts';

type CheckedResult<Body = unknown> = HttpResponse<string, Body> | InvalidResponse;
type Checked<Body = unknown> = (
  client: Client,
  input: OperationInput,
) => Promise<CheckedResult<Body>>;
type Read<Body = unknown> = (client: Client) => Promise<CheckedResult<Body>>;
type QueryKey = readonly unknown[];
type QueryOptions = {
  queryKey: QueryKey;
  queryFn: (context: { signal: AbortSignal }) => Promise<CheckedResult>;
};
type QueryModule = {
  getItemQueryKey: (client: Client, key: readonly (string | number)[]) => QueryKey;
  getItemQueryOptions: (
    client: Client,
    key: readonly (string | number)[],
    input: OperationInput,
    options?: CallOptions,
  ) => QueryOptions;
};
type MutationModule = {
  saveItemMutationOptions: (
    client: Client,
    key: readonly (string | number)[],
  ) => { mutationFn?: (input: OperationInput) => Promise<CheckedResult> };
};
type QueryRuntime = {
  QueryClient: new (options: { defaultOptions: { queries: { retry: boolean } } }) => {
    clear: () => void;
    fetchQuery: (options: QueryOptions) => Promise<CheckedResult>;
    cancelQueries: (filter: Pick<QueryOptions, 'queryKey'>) => Promise<void>;
  };
};
type Reply = {
  variant: string;
  status: number;
  mediaType?: string;
  body?: unknown;
  headers?: RequestInit['headers'];
};
type Handler = (
  origin: string | URL,
  resolve: (context: { request: Request; params: typeof pathInput }) => Reply | Promise<Reply>,
) => HttpHandler;

const run = promisify(execFile);
const compiler = fileURLToPath(import.meta.resolve('typescript/bin/tsc'));
const require = createRequire(import.meta.url);
const json = 'application/json';
const problemJson = 'application/problem+json';
const baseUrl = 'https://mock.invalid/sdk%20root/?keep=1';
const stringSchema = { type: 'string' };
const path = '/café/{collection}/{id}.json';
const itemId = 'a/b ?æ';
const pathInput = { collection: 'shared', id: itemId };
const itemInput = { path: pathInput, query: { page: 0 } };
const mockBody = { item: 'hello' };

function itemContract() {
  const item = {
    type: 'object',
    properties: { item: stringSchema },
    required: ['item'],
    additionalProperties: false,
  };
  const problem = {
    type: 'object',
    properties: { error: stringSchema },
    required: ['error'],
    additionalProperties: false,
  };
  const entry = (description: string, schema: object, mediaType = json) => ({
    description,
    content: { [mediaType]: { schema } },
  });
  return {
    openapi: '3.1.1',
    info: { title: 'Integration fixture', version: '1' },
    paths: {
      [path]: {
        parameters: ['collection', 'id'].map((name) => ({
          name,
          in: 'path',
          required: true,
          schema: stringSchema,
        })),
        get: {
          operationId: 'getItem',
          parameters: [{ name: 'page', in: 'query', schema: { type: 'integer' } }],
          responses: {
            200: entry('Item', item),
            204: { description: 'No item' },
            404: entry('Missing', problem, problemJson),
            '4XX': entry('Other client error', problem),
          },
        },
        post: {
          operationId: 'saveItem',
          requestBody: {
            required: true,
            content: { [json]: { schema: item } },
          },
          responses: { 201: entry('Saved', item) },
        },
        head: {
          operationId: 'headItem',
          responses: { 200: { description: 'Metadata only' } },
        },
      },
      '/stream': {
        get: {
          operationId: 'streamItems',
          responses: { 200: entry('Updates', stringSchema, 'text/event-stream') },
        },
      },
      '/blobs': {
        get: {
          operationId: 'downloadBlobs',
          responses: {
            200: entry('File', { type: 'string', format: 'binary' }, 'application/octet-stream'),
          },
        },
      },
    },
  };
}

async function workspace(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'openapi-integrations-test-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, 'fixture.json');
  const output = join(directory, 'sdk');
  const modules = join(directory, 'node_modules');
  await mkdir(join(modules, '@tanstack'), { recursive: true });
  await symlink(
    fileURLToPath(new URL('../../node_modules/@tanstack/react-query', import.meta.url)),
    join(modules, '@tanstack/react-query'),
    'dir',
  );
  await symlink(
    fileURLToPath(new URL('../../node_modules/msw', import.meta.url)),
    join(modules, 'msw'),
    'dir',
  );
  await symlink(output, join(modules, 'fixture-sdk'), 'dir');
  await writeFile(join(directory, 'package.json'), '{"type":"module"}\n');
  await writeFile(input, JSON.stringify(itemContract()));
  await generateClient({
    input,
    output,
    packageName: 'fixture-sdk',
    integrations: ['tanstack-query', 'msw'],
  });
  return {
    directory,
    output,
    input,
    load: async <Module>(file: string): Promise<Module> =>
      (await import(pathToFileURL(join(output, file)).href)) as Module,
  };
}

void test('emits optional standalone integration subpaths and checks consumer types', async (context) => {
  const { directory, output, input } = await workspace(context);
  const plain = join(directory, 'plain');
  await generateClient({ input, output: plain, packageName: 'fixture-sdk' });
  const files = await readdir(plain);
  assert.equal(files.includes('msw'), false);
  assert.equal(files.includes('tanstack-query'), false);
  for (const file of ['index.js', 'runtime.js', 'raw/getItem.js', 'operations/getItem.js']) {
    assert.deepEqual(await readFile(join(output, file)), await readFile(join(plain, file)), file);
  }
  const queryFiles = await readdir(join(output, 'tanstack-query'));
  assert.equal(queryFiles.includes('_shared.js'), true);
  assert.equal(queryFiles.includes('streamItems.js'), false);
  assert.equal((await readdir(join(output, 'msw'))).includes('streamItems.js'), true);
  const probe = join(directory, 'consumer.ts');
  await writeFile(
    probe,
    `
import { useMutation, useQuery } from '@tanstack/react-query';
import { createClient } from 'fixture-sdk';
import type { GetItemResult } from 'fixture-sdk/operations/getItem';
import { getItemQueryOptions } from 'fixture-sdk/tanstack-query/getItem';
import { saveItemMutationOptions } from 'fixture-sdk/tanstack-query/saveItem';
import { getItemHandler } from 'fixture-sdk/msw/getItem';
import type { GetItemMockReply } from 'fixture-sdk/msw/getItem';
const client = createClient({baseUrl:'https://mock.invalid'});

export function useItem() {
  const query = useQuery(getItemQueryOptions(client, ['account', 'one'], {path:{collection:'a',id:'one'}}));
  const selected: GetItemResult | undefined = query.data;
  const mutation = useMutation(saveItemMutationOptions(client, ['account']));
  mutation.mutate({path:{collection:'a',id:'one'},body:{item:'saved'}});
  // @ts-expect-error Required body stays required in mutation variables.
  mutation.mutate({path:{collection:'a',id:'one'}});
  return selected;
}

// @ts-expect-error A cache key requires an explicit identity scope.
getItemQueryOptions(client, [], {path:{collection:'a',id:'one'}});
// @ts-expect-error The declared response body is discriminated by status and media type.
const reply: GetItemMockReply = {variant:'404',status:404,mediaType:'application/problem+json',body:{item:'oops'}};
// @ts-expect-error A bodyless response cannot send a body.
const empty: GetItemMockReply = {variant:'204',status:204,body:{item:'oops'}};
getItemHandler(client.baseUrl, ({request,params}) => {
  const requestInfo: Request = request;
  return {variant:'200',status:200,mediaType:'application/json',body:{item:params.id+requestInfo.method}};
});
void [reply, empty];
`,
  );
  await run(
    process.execPath,
    [
      compiler,
      '--ignoreConfig',
      '--strict',
      '--exactOptionalPropertyTypes',
      '--noEmit',
      '--module',
      'nodenext',
      '--target',
      'es2022',
      '--lib',
      'es2024,dom,dom.iterable',
      probe,
    ],
    { cwd: directory },
  );
});

void test('query keys isolate scopes, preserve HTTP outcomes, and propagate abort signals', async (context) => {
  const { load } = await workspace(context);
  const { createClient } = await load<{ createClient: typeof createSdkClient }>('index.js');
  const { getItemQueryKey, getItemQueryOptions } = await load<QueryModule>(
    'tanstack-query/getItem.js',
  );
  const { saveItemMutationOptions } = await load<MutationModule>('tanstack-query/saveItem.js');
  const { QueryClient }: QueryRuntime = await import(
    pathToFileURL(require.resolve('@tanstack/react-query')).href
  );
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  context.after(() => queryClient.clear());
  const client = createClient({
    baseUrl,
    fetch: async (request) => {
      assert.ok(request instanceof Request);
      return request.method === 'POST'
        ? Response.json(await request.json(), { status: 201 })
        : Response.json(
            { error: 'missing' },
            { status: 404, headers: { 'Content-Type': problemJson } },
          );
    },
  });
  const key = getItemQueryKey(client, ['account-1', 'item', 0]);
  assert.equal(key.includes(client.baseUrl), true);
  assert.notDeepEqual(key, getItemQueryKey(client, ['account-2', 'item', 0]));
  assert.notDeepEqual(key, getItemQueryKey(client, ['account-1', 'item', 1]));
  assert.notDeepEqual(
    key,
    getItemQueryKey(createClient({ baseUrl: 'https://elsewhere.invalid/' }), [
      'account-1',
      'item',
      0,
    ]),
  );
  assert.throws(() => getItemQueryKey(client, []), /non-empty cache identity scope/);
  assert.throws(() => getItemQueryKey(client, ['account-1', Number.NaN]), /finite numbers/);
  const query = getItemQueryOptions(client, ['account-1', 'item', 0], itemInput, {
    headers: { Authorization: 'test-secret-do-not-cache' },
  });
  assert.deepEqual(query.queryKey, key);
  assert.equal(JSON.stringify(query.queryKey).includes('test-secret-do-not-cache'), false);
  const outcome = await queryClient.fetchQuery(query);
  assert.ok(outcome.kind === 'http');
  assert.equal(outcome.status, 404);
  assert.deepEqual(outcome.body, { error: 'missing' });
  const mutation = saveItemMutationOptions(client, ['account-1']);
  assert.ok(mutation.mutationFn !== undefined);
  const saved = await mutation.mutationFn({ path: pathInput, body: mockBody });
  assert.ok(saved.kind === 'http');
  assert.equal(saved.status, 201);
  assert.deepEqual(saved.body, mockBody);

  const external = new AbortController();
  for (const [mode, abort] of [
    [
      'observer',
      (options: QueryOptions) => queryClient.cancelQueries({ queryKey: options.queryKey }),
    ],
    ['caller', () => external.abort(new Error('caller cancelled'))],
  ] as const) {
    const requestStarted = Promise.withResolvers<AbortSignal>();
    const waiting = createClient({
      baseUrl,
      fetch: (request) => {
        assert.ok(request instanceof Request);
        requestStarted.resolve(request.signal);
        return new Promise((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason), {
            once: true,
          });
        });
      },
    });
    const options = getItemQueryOptions(waiting, ['account-1', mode], itemInput, {
      signal: external.signal,
    });
    const failure = assert.rejects(
      queryClient.fetchQuery(options),
      mode === 'caller' ? /caller cancelled/ : /CancelledError/,
    );
    const requestSignal = await requestStarted.promise;
    await abort(options);
    await failure;
    assert.equal(requestSignal.aborted, true, mode);
    if (mode === 'caller') assert.equal(requestSignal.reason, external.signal.reason);
  }
});

void test('MSW handlers use the exact origin, path prefix, method, and encoded path captures', async (context) => {
  const { load } = await workspace(context);
  const { createClient, getItem, saveItem, headItem, streamItems, downloadBlobs } = await load<{
    createClient: typeof createSdkClient;
    getItem: Checked;
    saveItem: Checked;
    headItem: Checked;
    streamItems: Read<Response>;
    downloadBlobs: Read<Blob>;
  }>('index.js');
  const { getItemHandler } = await load<{ getItemHandler: Handler }>('msw/getItem.js');
  const { saveItemHandler } = await load<{ saveItemHandler: Handler }>('msw/saveItem.js');
  const { headItemHandler } = await load<{ headItemHandler: Handler }>('msw/headItem.js');
  const { streamItemsHandler } = await load<{ streamItemsHandler: Handler }>('msw/streamItems.js');
  const { downloadBlobsHandler } = await load<{ downloadBlobsHandler: Handler }>(
    'msw/downloadBlobs.js',
  );
  const { mockResponse } = await load<{
    mockResponse: (
      method: string,
      responses: Record<string, readonly string[]>,
      reply: Reply,
    ) => Response;
  }>('msw/_shared.js');
  const calls: string[] = [];
  assert.throws(
    () => getItemHandler('file:///not-an-origin', () => assert.fail('invalid mock origin')),
    /HTTP mock base URL/,
  );
  assert.throws(
    () =>
      mockResponse('GET', { 404: [problemJson], '4XX': [json] }, { variant: '4XX', status: 404 }),
    /status does not match the declared variant/,
  );
  assert.throws(
    () =>
      mockResponse(
        'GET',
        { 200: [json] },
        { variant: '200', status: 200, mediaType: 'text/plain' },
      ),
    /media type is not declared/,
  );
  const server = setupServer(
    getItemHandler('https://other.invalid/sdk%20root', () => assert.fail('matched another origin')),
    getItemHandler('https://mock.invalid/other', () => assert.fail('matched another path prefix')),
    getItemHandler(baseUrl, ({ request, params }) => {
      calls.push(request.method);
      assert.equal(request instanceof Request, true);
      assert.deepEqual(params, pathInput);
      const requestUrl = new URL(request.url);
      assert.equal(requestUrl.pathname, '/sdk%20root/caf%C3%A9/shared/a%2Fb%20%3F%C3%A6.json');
      assert.equal(requestUrl.search, '?keep=1&page=0');
      return { variant: '404', status: 404, mediaType: problemJson, body: { error: 'missing' } };
    }),
    saveItemHandler(baseUrl, async ({ request, params }) => {
      calls.push(request.method);
      assert.deepEqual(params, pathInput);
      assert.deepEqual(await request.json(), mockBody);
      return { variant: '201', status: 201, mediaType: json, body: mockBody };
    }),
    headItemHandler(baseUrl, () => ({ variant: '200', status: 200, headers: { 'X-Count': '1' } })),
    streamItemsHandler(baseUrl, () => ({
      variant: '200',
      status: 200,
      mediaType: 'text/event-stream',
      body: 'data: hello\n\n',
    })),
    downloadBlobsHandler(baseUrl, () => ({
      variant: '200',
      status: 200,
      mediaType: 'application/octet-stream',
      body: new Blob(['fixture']),
    })),
  );
  server.listen({ onUnhandledFrame: 'error' });
  context.after(() => server.close());
  const client = createClient({ baseUrl });
  const missing = await getItem(client, itemInput);
  assert.ok(missing.kind === 'http');
  assert.equal(missing.variant, '404');
  assert.equal(missing.mediaType, problemJson);
  assert.deepEqual(missing.body, { error: 'missing' });
  assert.equal((await saveItem(client, { path: pathInput, body: mockBody })).status, 201);
  const head = await headItem(client, { path: pathInput });
  assert.ok(head.kind === 'http');
  assert.equal(head.headers.get('x-count'), '1');
  assert.equal(head.body, undefined);
  const streamed = await streamItems(client);
  assert.ok(streamed.kind === 'http');
  assert.equal(await streamed.body.text(), 'data: hello\n\n');
  const downloaded = await downloadBlobs(client);
  assert.ok(downloaded.kind === 'http');
  assert.equal(await downloaded.body.text(), 'fixture');
  assert.deepEqual(calls, ['GET', 'POST']);
});
