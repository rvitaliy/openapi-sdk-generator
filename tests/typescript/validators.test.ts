import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { API } from 'typescript/async';
import { generateClient } from '../../src/index.ts';
import { publishClient } from '../../src/core/output.ts';
import { createValidatorRegistry } from '../../src/typescript/validators.ts';
import type {
  Client,
  createClient as createSdkClient,
  HttpResponse,
  InvalidResponse,
  ResponseDecodeOptions,
  ResponseInput,
} from '../../src/typescript/runtime.ts';

type Read = (client: Client) => Promise<HttpResponse | InvalidResponse>;
type Decode = (
  input: ResponseInput,
  options?: ResponseDecodeOptions,
) => HttpResponse | InvalidResponse;

const json = 'application/json';

function response(schema: object) {
  return { description: 'Fixture response', content: { [json]: { schema } } };
}

function operation(operationId: string, responses: Record<string, ReturnType<typeof response>>) {
  return { get: { operationId, responses } };
}

async function buildBrowserEntry(directory: string, contents: string) {
  return build({
    stdin: { contents, resolveDir: directory, loader: 'ts' },
    platform: 'browser',
    format: 'esm',
    bundle: true,
    minify: true,
    write: false,
    metafile: true,
  });
}

void test('shares validators by assertions and reference within the same schema resource', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'openapi-shared-validators-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'sdk');
  const input = join(directory, 'openapi.json');
  const sharedReference = { $ref: '#/components/schemas/SharedError' };
  const sharedInline = {
    type: 'object',
    properties: { description: { type: 'string', const: 'inline-validator-sentinel' } },
    required: ['description'],
    additionalProperties: false,
  };
  const differentOrder = {
    additionalProperties: false,
    required: ['description'],
    properties: {
      description: { title: 'Display text', const: 'inline-validator-sentinel', type: 'string' },
    },
    description: 'An annotation on the object',
    type: 'object',
  };

  await writeFile(
    input,
    JSON.stringify({
      openapi: '3.1.0',
      info: { title: 'Standalone validators', version: '1.0.0' },
      paths: {
        '/one': operation('readOne', {
          200: response(sharedInline),
          400: response(sharedReference),
          422: response(sharedReference),
        }),
        '/two': operation('readTwo', {
          200: response(differentOrder),
          400: response({ ...sharedReference, description: 'Shared error' }),
        }),
        '/other%25': operation('readOther', {
          200: response({ type: 'string', const: 'unrelated-validator-sentinel' }),
        }),
        '/tree': operation('readTree', {
          200: response({ $ref: '#/components/schemas/Tree' }),
        }),
        '/empty': {
          head: { operationId: 'readHead', responses: { 200: { description: 'Head response' } } },
          get: { operationId: 'readEmpty', responses: { 204: { description: 'No content' } } },
        },
      },
      components: {
        schemas: {
          Tree: {
            type: 'object',
            properties: {
              id: { type: 'string', format: 'uuid' },
              timestamp: {
                type: 'string',
                format: 'date-time',
                pattern: '^2026-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$',
              },
              next: { $ref: '#/components/schemas/Tree' },
            },
            required: ['id'],
          },
          SharedError: {
            type: 'array',
            uniqueItems: true,
            items: {
              type: 'object',
              properties: { code: { type: 'string' } },
              required: ['code'],
            },
          },
        },
      },
    }),
  );
  assert.equal(await generateClient({ input, output }), 6);
  const files = await readdir(join(output, 'validators'));
  assert.equal(
    files.filter((file) => /^_validate_[a-f0-9]{64}\.d\.mts$/u.test(file) === true).length,
    4,
  );

  const loadedValidators = new Set<string>();
  const hook = registerHooks({
    load(url, context, nextLoad) {
      if (url.includes('/validators/') === true) loadedValidators.add(url);
      return nextLoad(url, context);
    },
  });
  try {
    await import(pathToFileURL(join(output, 'raw', 'index.js')).href);
    assert.equal(loadedValidators.size, 0);
    await import(pathToFileURL(join(output, 'operations', 'readOne.js')).href);
  } finally {
    hook.deregister();
  }
  assert.notEqual(loadedValidators.size, 0);
  const nativeCode = await Promise.all(
    [...loadedValidators].map((url) => readFile(new URL(url), 'utf8')),
  );
  assert.match(nativeCode.join('\n'), /inline-validator-sentinel/u);
  assert.doesNotMatch(nativeCode.join('\n'), /unrelated-validator-sentinel/u);
  assert.doesNotMatch(nativeCode.join('\n'), /^\/\/ openapi-validator-binding:/mu);

  const raw = await buildBrowserEntry(output, "export { readOneRaw } from './raw/index.js';");
  assert.equal(
    Object.keys(raw.metafile.inputs).some(
      (path) => /\/(?:validators|operations)\//u.test(path) === true,
    ),
    false,
  );
  const rawEntry = raw.outputFiles[0];
  assert.ok(rawEntry !== undefined);
  assert.doesNotMatch(rawEntry.text, /inline-validator-sentinel|invalid-response/u);

  const pure = await buildBrowserEntry(
    output,
    "export { decodeReadOneResponse } from './index.js';",
  );
  const pureEntry = pure.outputFiles[0];
  assert.ok(pureEntry !== undefined);
  assert.match(pureEntry.text, /inline-validator-sentinel/u);
  assert.doesNotMatch(
    pureEntry.text,
    /unrelated-validator-sentinel|\bnew (?:Request|Function)\b|\breadResponseBody\b/u,
  );
  assert.equal(
    Object.keys(pure.metafile.inputs).some((path) => path.includes('projection') === true),
    false,
  );

  const checked = await buildBrowserEntry(
    output,
    "export { createClient, decodeReadTreeResponse, readOne, readTree } from './index.js';",
  );
  assert.ok(
    Object.keys(checked.metafile.inputs).some((path) => path.includes('/validators/') === true),
  );
  const checkedEntry = checked.outputFiles[0];
  assert.ok(checkedEntry !== undefined);
  const code = checkedEntry.text;
  assert.match(code, /inline-validator-sentinel/u);
  assert.doesNotMatch(code, /unrelated-validator-sentinel|new Function\b/u);

  const {
    createClient,
    decodeReadTreeResponse,
    readOne,
    readTree,
  }: {
    createClient: typeof createSdkClient;
    decodeReadTreeResponse: Decode;
    readOne: Read;
    readTree: Read;
  } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  const clientFor = (body: unknown, status: number) =>
    createClient({
      baseUrl: 'https://fixture.invalid',
      fetch: async () => Response.json(body, { status }),
    });
  const valid = await readOne(clientFor([{ code: 'example' }], 400));
  assert.ok(valid.kind === 'http');
  assert.deepEqual(valid.body, [{ code: 'example' }]);
  const invalid = await readOne(clientFor([{ code: 'example' }, { code: 'example' }], 422));
  assert.ok(invalid.kind === 'invalid-response');
  assert.equal(invalid.reason, 'schema');
  const id = 'c2fb4b13-1e9d-4cce-baaa-99d8d27de1e0';
  assert.equal((await readTree(clientFor({ id, next: { id } }, 200))).kind, 'http');
  const invalidTree = await readTree(clientFor({ id, next: { id: 'invalid' } }, 200));
  assert.ok(invalidTree.kind === 'invalid-response');
  assert.equal(invalidTree.reason, 'schema');

  const timestamp = '2026-10-04T10:00:60Z';
  const decode = (body: unknown, options?: ResponseDecodeOptions) =>
    decodeReadTreeResponse({ status: 200, headers: new Headers(), mediaType: json, body }, options);
  const delegated = Object.freeze({ delegateFormats: Object.freeze(['date-time']) });
  const tree = { id, next: { id, timestamp } };
  assert.equal((await readTree(clientFor(tree, 200))).kind, 'invalid-response');
  assert.equal(decode(tree).kind, 'invalid-response');
  assert.equal(decode(tree, { delegateFormats: ['DATE-TIME'] }).kind, 'invalid-response');
  const decoded = decode(tree, delegated);
  assert.equal(decoded.kind, 'http');
  assert.equal(decoded.body, tree);
  assert.equal(decode(tree).kind, 'invalid-response');
  assert.equal(
    decode({ id, next: { id: 'invalid', timestamp } }, delegated).kind,
    'invalid-response',
  );
  assert.equal(
    decode({ id, next: { id, timestamp: 'invalid' } }, delegated).kind,
    'invalid-response',
  );
  assert.equal(
    decode({ id, next: { id: 'alternate-identifier' } }, { delegateFormats: ['uuid'] }).kind,
    'http',
  );
  assert.equal(decode(tree, { delegateFormats: ['uuid'] }).kind, 'invalid-response');
});

for (const { kind, line } of [
  { kind: 'virtual module banner', line: '// openapi-validator-binding:keep this literal' },
  { kind: 'bare chunk import', line: 'import "./chunk-ABC123.mjs";' },
]) {
  void test(`preserves a multiline schema const resembling a ${kind}`, async (context) => {
    const directory = await mkdtemp(join(tmpdir(), 'openapi-validator-literal-'));
    context.after(() => rm(directory, { recursive: true, force: true }));
    const input = join(directory, 'openapi.json');
    const output = join(directory, 'sdk');
    const literal = ['First line', 'Second line', line, 'Fourth line', 'Last line'].join('\n');
    await writeFile(
      input,
      JSON.stringify({
        openapi: '3.1.0',
        info: { title: 'Validator literal', version: '1.0.0' },
        paths: {
          '/item': operation('readItem', { 200: response({ type: 'string', const: literal }) }),
        },
      }),
    );
    assert.equal(await generateClient({ input, output }), 1);
    const { decodeReadItemResponse }: { decodeReadItemResponse: Decode } = await import(
      pathToFileURL(join(output, 'operations', 'readItem.js')).href
    );
    const decode = (body: string) =>
      decodeReadItemResponse({ status: 200, headers: new Headers(), mediaType: json, body });
    assert.equal(decode(literal).kind, 'http');
    assert.equal(decode(literal.replace(`${line}\n`, '')).kind, 'invalid-response');
  });
}

void test('keeps validator bindings stable when an unrelated route sorts first', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'openapi-stable-validators-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, 'openapi.json');
  const before = join(directory, 'before');
  const after = join(directory, 'after');
  const operationPath = join('operations', 'readItem.ts');
  const original = {
    openapi: '3.1.0',
    info: { title: 'Validator identity', version: '1.0.0' },
    paths: {
      '/items': operation('readItem', {
        200: response({ $ref: '#/components/schemas/Item' }),
      }),
    },
    components: { schemas: { Item: { type: 'string', const: 'original' } } },
  };

  await writeFile(input, JSON.stringify(original));
  assert.equal(await generateClient({ input, output: before }), 1);
  await writeFile(
    input,
    JSON.stringify({
      ...original,
      paths: {
        ...original.paths,
        '/a': operation('readFirst', { 200: response({ type: 'integer' }) }),
      },
      components: { schemas: { Item: { type: 'string', const: 'updated' } } },
    }),
  );
  assert.equal(await generateClient({ input, output: after }), 2);

  const decode = async (output: string, body: unknown) => {
    const { decodeReadItemResponse }: { decodeReadItemResponse: Decode } = await import(
      pathToFileURL(join(output, 'operations', 'readItem.js')).href
    );
    return decodeReadItemResponse({ status: 200, headers: new Headers(), mediaType: json, body });
  };
  assert.equal((await decode(before, 'original')).kind, 'http');
  assert.equal((await decode(before, 'updated')).kind, 'invalid-response');
  assert.equal((await decode(after, 'original')).kind, 'invalid-response');
  assert.equal((await decode(after, 'updated')).kind, 'http');

  const wrapper = await readFile(join(before, operationPath), 'utf8');
  assert.equal(await readFile(join(after, operationPath), 'utf8'), wrapper);
});

void test('replaces owned numeric validator files during SDK regeneration', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'openapi-legacy-validators-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, 'openapi.json');
  const output = join(directory, 'sdk');
  const options = { input, output, sourceOnly: true };
  const legacyFiles = ['_validate0.d.mts', '_validate0.mjs'];

  await publishClient(output, { check: false, sourceOnly: true }, async (staging) => {
    const validators = join(staging, 'validators');
    await mkdir(validators);
    await writeFile(
      join(validators, '_validate0.d.mts'),
      'export const _validate0: (body: unknown) => boolean;\n',
    );
    await writeFile(
      join(validators, '_validate0.mjs'),
      'export const _validate0 = (body) => typeof body === "string";\n',
    );
  });
  assert.deepEqual((await readdir(join(output, 'validators'))).sort(), legacyFiles);
  await writeFile(
    input,
    JSON.stringify({
      openapi: '3.1.0',
      info: { title: 'Validator file migration', version: '1.0.0' },
      paths: { '/items': operation('readItem', { 200: response({ type: 'number' }) }) },
    }),
  );

  assert.equal(await generateClient(options), 1);
  const published = await readdir(join(output, 'validators'));
  assert.ok(legacyFiles.every((file) => published.includes(file) === false));
  assert.equal(await generateClient({ ...options, check: true }), 1);
});

void test('keeps reference bases and schema object keys distinct in the validator registry', () => {
  const shared = { $ref: 'target' };
  const document = {
    left: { $id: 'https://left.invalid', schema: shared },
    right: { $id: 'https://right.invalid', schema: shared },
    leftObject: { type: 'object', properties: { description: { const: 'left' } } },
    rightObject: { type: 'object', properties: { description: { const: 'right' } } },
  };
  const registry = createValidatorRegistry(document);
  assert.equal(
    registry.register('#/left/schema', 'first'),
    registry.register('#/left/schema', 'next'),
  );
  assert.notEqual(
    registry.register('#/left/schema', 'first'),
    registry.register('#/right/schema', 'next'),
  );
  assert.notEqual(
    registry.register('#/leftObject', 'first'),
    registry.register('#/rightObject', 'next'),
  );
});

void test('removes unreachable validator statements and preserves validation', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'openapi-reachable-validators-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'sdk');
  const input = join(directory, 'openapi.json');
  const schema = {
    type: 'object',
    required: ['entries', 'alwaysEmpty'],
    additionalProperties: false,
    properties: {
      entries: {
        type: 'array',
        uniqueItems: true,
        items: {
          type: 'object',
          required: ['item'],
          properties: { item: { type: 'string' } },
          additionalProperties: false,
        },
      },
      impossible: { not: {} },
      alwaysEmpty: { type: 'array', items: { not: {} } },
    },
  };
  await writeFile(
    input,
    JSON.stringify({
      openapi: '3.1.0',
      info: { title: 'Validator control flow', version: '1.0.0' },
      paths: { '/fixture': operation('readFixture', { 200: response(schema) }) },
    }),
  );
  assert.equal(await generateClient({ input, output }), 1);
  const { decodeReadFixtureResponse }: { decodeReadFixtureResponse: Decode } = await import(
    pathToFileURL(join(output, 'operations', 'readFixture.js')).href
  );
  const decode = (body: unknown) =>
    decodeReadFixtureResponse({ status: 200, headers: new Headers(), mediaType: json, body });
  const valid = { entries: [{ item: 'first' }, { item: 'second' }], alwaysEmpty: [] };
  const result = decode(valid);
  assert.ok(result.kind === 'http');
  assert.equal(result.body, valid);
  for (const [description, body] of Object.entries({
    'extra field': { ...valid, extra: true },
    'extra item field': { ...valid, entries: [{ item: 'first', extra: true }] },
    'duplicate items': { ...valid, entries: [{ item: 'first' }, { item: 'first' }] },
    'impossible field': { ...valid, impossible: null },
    'impossible array item': { ...valid, alwaysEmpty: [null] },
  })) {
    const invalid = decode(body);
    assert.ok(invalid.kind === 'invalid-response', description);
    assert.equal(invalid.reason, 'schema', description);
  }

  const validators = join(output, 'validators');
  const files = (await readdir(validators))
    .filter((name) => name.endsWith('.mjs') === true)
    .map((name) => join(validators, name));
  assert.ok(files.length > 0);
  await using api = new API();
  await using program = await api.createProgram(files, {
    allowJs: true,
    checkJs: true,
    allowUnreachableCode: false,
    noLib: true,
    noResolve: true,
    types: [],
  });
  // TS7027 reports unreachable code while respecting JavaScript declaration hoisting.
  const unreachable = (await program.getSemanticDiagnostics()).filter(({ code }) => code === 7027);
  assert.deepEqual(
    unreachable.map(({ fileName, pos }) => [fileName, pos]),
    [],
  );
});
