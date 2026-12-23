import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { generateClient } from '../../src/index.ts';
import type {
  CallOptions,
  Client,
  createClient as createSdkClient,
  OperationInput,
} from '../../src/typescript/runtime.ts';

const route = '/widgets/{parts}/{selection}/{id}';
const routePointer = '#/paths/~1widgets~1{parts}~1{selection}~1{id}';
const operationPointer = `${routePointer}/post`;
const json = 'application/json';
const scalar = { type: 'string' };
const scalars = { type: 'array', items: scalar };
const flat = {
  type: 'object',
  properties: { label: scalar, active: { type: 'boolean' } },
  additionalProperties: false,
};

function fixture() {
  return {
    openapi: '3.2.1',
    info: { title: 'Wire profile', version: '1' },
    paths: {
      [route]: {
        'x-path-metadata': { probe: true },
        parameters: [
          { in: 'path', name: 'parts', required: true, style: 'simple', schema: scalars },
          { in: 'path', name: 'selection', required: true, explode: false, schema: flat },
          { in: 'path', name: 'id', required: true, schema: scalar },
        ],
        post: {
          operationId: 'postWidget',
          requestBody: { $ref: '#/components/requestBodies/RequiredJson' },
          parameters: [
            { in: 'query', name: 'tags', schema: scalars, style: 'form', explode: true },
            { in: 'query', name: 'filters', schema: { $ref: '#/components/schemas/Filters' } },
            { in: 'header', name: 'X-Values', schema: scalars },
            { in: 'header', name: 'X-Map', schema: flat },
            { in: 'header', name: 'X-Opaque', schema: scalar },
            {
              in: 'header',
              name: 'Content-Type',
              required: true,
              schema: { const: 'text/plain' },
            },
          ],
          responses: {
            'x-status-metadata': 'something',
            '2XX': { description: 'Range' },
            200: {
              description: 'Exact',
              content: { [json]: { schema: { type: 'boolean' } } },
              'x-response-metadata': false,
            },
          },
        },
      },
      'x-paths-metadata': 'no operation',
    },
    components: {
      schemas: { Filters: flat },
      requestBodies: {
        RequiredJson: {
          required: true,
          content: {
            [json]: { schema: { type: 'object' } },
          },
        },
      },
    },
  };
}

type Fixture = ReturnType<typeof fixture>;
type WidgetOperation = Fixture['paths'][typeof route]['post'];

async function workspace(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'openapi-profile-test-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, 'fixture.json');
  return {
    directory,
    generate: async (document: Fixture & { jsonSchemaDialect?: string }, output = 'client') => {
      await writeFile(input, JSON.stringify(document));
      const destination = join(directory, output);
      assert.equal(await generateClient({ input, output: destination }), 1);
      return destination;
    },
  };
}

void test('accepts OpenAPI 3.1 and 3.2 profiles and rejects unknown versions and dialects', async (context) => {
  const { generate } = await workspace(context);
  const document = fixture();
  for (const [openapi, jsonSchemaDialect] of [
    ['3.1.2', 'https://spec.openapis.org/oas/3.1/dialect/base'],
    ['3.2.0', 'https://json-schema.org/draft/2020-12/schema'],
    ['3.2.1', 'https://spec.openapis.org/oas/3.2/dialect/2026-02-26'],
  ] as const) {
    await generate({ ...document, openapi, jsonSchemaDialect }, openapi);
  }
  for (const openapi of ['3.0.4', '3.2', '3.3.0']) {
    await assert.rejects(generate({ ...document, openapi }), /Expected an OpenAPI 3\.1 or 3\.2/);
  }
  const unknownDialect = { ...document, jsonSchemaDialect: 'https://fixture.invalid/dialect' };
  await assert.rejects(generate(unknownDialect), /Unsupported JSON Schema dialect/);
});

void test('rejects unsupported OpenAPI 3.2 operations before publishing a partial client', async (context) => {
  const { generate, directory } = await workspace(context);
  for (const method of ['query', 'additionalOperations']) {
    const document = fixture();
    const item = document.paths[route];
    const operation = { ...item.post, operationId: 'otherWidget' };
    Object.assign(item, { [method]: method === 'query' ? operation : { COPY: operation } });
    await assert.rejects(generate(document), (error) => {
      assert.ok(error instanceof Error);
      assert.ok(
        error.message.includes(`Unsupported OpenAPI field ${method} at ${routePointer}/${method}`),
      );
      return true;
    });
  }
  assert.deepEqual(await readdir(directory), ['fixture.json']);
});

void test('default styles encode flat path and query values and preserve opaque scalar headers', async (context) => {
  const { generate } = await workspace(context);
  const output = await generate(fixture());
  const {
    createClient,
    postWidgetRaw,
  }: {
    createClient: typeof createSdkClient;
    postWidgetRaw: (
      client: Client,
      input: OperationInput,
      options?: CallOptions,
    ) => Promise<Response>;
  } = await import(pathToFileURL(join(output, 'index.ts')).href);
  const calls: Request[] = [];
  const client = createClient({
    baseUrl: 'https://fixture.invalid/sdk?from=base',
    fetch: async (request) => {
      assert.ok(request instanceof Request);
      calls.push(request);
      return new Response(null, { status: 204 });
    },
  });
  const input = {
    path: { parts: ['a,b', 'a/b'], selection: { label: 'a#b', active: false }, id: '!abc*' },
    query: { filters: { label: "a ~'*", active: false }, tags: ['a+b', 'x&y'] },
    headers: {
      'X-Values': ['a,b', 'a b'],
      'X-Map': { label: 'a,b', active: false },
      'X-Opaque': 'opaque:key=keep/this',
    },
    body: {},
  };
  await postWidgetRaw(client, input, {
    headers: { 'Content-Type': 'Application/JSON; charset=UTF-8' },
  });
  assert.equal(calls.length, 1);
  const [request] = calls;
  assert.ok(request !== undefined);
  assert.equal(
    request.url,
    'https://fixture.invalid/sdk/widgets/a%2Cb,a%2Fb/label,a%23b,active,false/%21abc%2A?from=base&label=a%20~%27%2A&active=false&tags=a%2Bb&tags=x%26y',
  );
  assert.equal(request.headers.get('x-values'), 'a%2Cb,a%20b');
  assert.equal(request.headers.get('x-map'), 'label,a%2Cb,active,false');
  assert.equal(request.headers.get('x-opaque'), 'opaque:key=keep/this');
  assert.deepEqual(await request.json(), {});
  await assert.rejects(
    postWidgetRaw(client, input, { headers: { 'Content-Type': 'text/plain' } }),
    /application\/json Content-Type/,
  );
  await assert.rejects(
    postWidgetRaw(client, { ...input, path: { ...input.path, id: '..' } }),
    /dot segments/,
  );
  await assert.rejects(
    postWidgetRaw(client, { ...input, path: { ...input.path, parts: [] } }),
    /Missing path parameter "parts"/,
  );
  await assert.rejects(
    postWidgetRaw(client, { ...input, query: { filters: { label: ['nested'] } } }),
    /must contain only strings, finite numbers, or booleans/,
  );
  assert.equal(calls.length, 1);
});

void test('normalizes OpenAPI parameter, status, and media ordering independently of source order', async (context) => {
  const { generate } = await workspace(context);
  const first = fixture();
  const second = fixture();
  const item = second.paths[route];
  item.parameters.reverse();
  item.post.parameters.reverse();
  const { responses } = item.post;
  Object.assign(item.post, { responses: Object.fromEntries(Object.entries(responses).reverse()) });
  Object.assign(first.paths[route].post.responses[200].content, {
    'text/plain': { schema: { type: 'string' } },
  });
  const content = first.paths[route].post.responses[200].content;
  Object.assign(second.paths[route].post.responses[200], {
    content: Object.fromEntries(Object.entries(content).reverse()),
  });
  const output = await generate(first);
  const reordered = await generate(second, 'reordered');
  for (const file of ['index.ts', 'raw/postWidget.ts', 'operations/postWidget.ts']) {
    assert.deepEqual(
      await readFile(join(output, file)),
      await readFile(join(reordered, file)),
      file,
    );
  }
});

const rejectionCases: readonly {
  label: string;
  change: (document: Fixture, operation: WidgetOperation) => void;
  pointer: string;
  message: RegExp;
  id?: string;
}[] = [
  {
    label: 'schema assertions beyond the supported keyword profile',
    change: (document) => {
      Object.assign(document.components.requestBodies.RequiredJson.content[json].schema, {
        propertyNames: false,
      });
    },
    pointer:
      '#/components/requestBodies/RequiredJson/content/application~1json/schema/propertyNames',
    message: /Unsupported JSON Schema keyword propertyNames/,
  },
  {
    label: 'unresolved schema references in an operation',
    change: (document) => {
      Object.assign(document.components.schemas, {
        Filters: { $ref: '#/components/schemas/Missing' },
      });
    },
    pointer: '#/components/schemas/Filters/$ref',
    message: /Unresolved reference/,
  },
  {
    label: 'a missing response component',
    change: (_document, operation) => {
      Object.assign(operation.responses, { 200: { $ref: '#/components/responses/Missing' } });
    },
    pointer: `${operationPointer}/responses/200/$ref`,
    message: /Unresolved reference/,
  },
  {
    label: 'array items that would require nested serialization',
    change: (_document, operation) => {
      const first = operation.parameters[0];
      assert.ok(first !== undefined);
      first.schema = { type: 'array', items: scalars };
    },
    pointer: `${operationPointer}/parameters/0/schema`,
    message: /Unsupported parameter schema shape/,
  },
  {
    label: 'nondefault parameter explosion',
    change: (_document, operation) => {
      const first = operation.parameters[0];
      assert.ok(first !== undefined);
      first.explode = false;
    },
    pointer: `${operationPointer}/parameters/0/explode`,
    message: /Unsupported parameter explode/,
  },
  {
    label: 'a required body without a schema',
    change: (document) => {
      Reflect.deleteProperty(
        document.components.requestBodies.RequiredJson.content[json],
        'schema',
      );
    },
    pointer: '#/components/requestBodies/RequiredJson/content/application~1json/schema',
    message: /Expected a JSON Schema/,
  },
  {
    label: 'a GET body',
    change: (document, operation) => {
      Reflect.deleteProperty(document.paths[route], 'post');
      Object.assign(document.paths[route], { get: operation });
    },
    pointer: `${routePointer}/get/requestBody`,
    message: /Fetch does not permit a request body/,
  },
  {
    label: 'a method forbidden by Fetch',
    change: (document, operation) => {
      Reflect.deleteProperty(document.paths[route], 'post');
      Object.assign(document.paths[route], { trace: operation });
    },
    pointer: `${routePointer}/trace`,
    message: /Fetch does not permit method TRACE/,
  },
  {
    label: 'a percent-encoded dot segment',
    change: (document) => {
      Object.assign(document.paths, { [`${route}/.%2e`]: document.paths[route] });
      Reflect.deleteProperty(document.paths, route);
    },
    pointer: `${routePointer}~1.%2e`,
    message: /Unsupported path item/,
  },
  {
    label: 'conflicting media types after case normalization',
    change: (_document, operation) => {
      Object.assign(operation.responses[200].content, {
        'Application/JSON': { schema: { type: 'boolean' } },
      });
    },
    pointer: `${operationPointer}/responses/200/content/application~1json`,
    message: /Ambiguous response media type/,
  },
  {
    label: 'an operation name reserved by generated filenames',
    change: (_document, operation) => {
      operation.operationId = 'indEX';
    },
    pointer: `${operationPointer}/operationId`,
    id: 'indEX',
    message: /Invalid or duplicate operationId/,
  },
];

void test('reports unsupported contracts with the operation and precise OpenAPI pointer', async (context) => {
  const { generate, directory } = await workspace(context);
  for (const { label, change, pointer, id = 'postWidget', message } of rejectionCases) {
    const document = fixture();
    change(document, document.paths[route].post);
    await assert.rejects(generate(document), (error) => {
      assert.ok(error instanceof Error, label);
      assert.match(error.message, message, label);
      assert.equal(error.message.includes(pointer), true, label);
      assert.equal(error.message.includes(`(operationId: ${id})`), true, label);
      return true;
    });
  }
  assert.deepEqual(await readdir(directory), ['fixture.json']);
});

void test('resolves schema references in generated components even when operations do not use them', async (context) => {
  const { generate } = await workspace(context);
  const document = fixture();
  Object.assign(document.components.schemas, { Orphan: { $ref: '#/components/schemas/Missing' } });
  await assert.rejects(
    generate(document),
    /Unresolved reference .* at #\/components\/schemas\/Orphan\/\$ref/,
  );
});
