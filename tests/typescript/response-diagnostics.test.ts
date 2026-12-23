import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { generateClient } from '../../src/index.ts';
import type {
  Client,
  createClient,
  HttpResponse,
  InvalidResponse,
  ResponseDecodeOptions,
  ResponseInput,
} from '../../src/typescript/runtime.ts';

void test('shared response validators report only the current operation and safe schema metadata on opt-in', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'openapi-response-diagnostics-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, 'openapi.json');
  const output = join(directory, 'sdk');
  const mediaType = 'application/json';
  const unsafeName = 'https://private.invalid/identity';
  const schema = {
    type: 'object',
    properties: {
      counts: { type: 'object', additionalProperties: { type: 'integer' } },
      [unsafeName]: { type: 'boolean' },
    },
    additionalProperties: false,
  };
  const responses = { 200: { description: 'Counts', content: { [mediaType]: { schema } } } };
  await writeFile(
    input,
    JSON.stringify({
      openapi: '3.2.1',
      info: { title: 'Diagnostics', version: '1' },
      paths: {
        '/one': { get: { operationId: 'readOne', responses } },
        '/two': { get: { operationId: 'readTwo', responses } },
      },
    }),
  );
  await generateClient({ input, output });
  const sdk: {
    createClient: typeof createClient;
    decodeReadOneResponse: (
      input: ResponseInput,
      options?: ResponseDecodeOptions,
    ) => HttpResponse | InvalidResponse;
    readTwo: (client: Client) => Promise<HttpResponse | InvalidResponse>;
  } = await import(pathToFileURL(join(output, 'index.js')).href);

  const headers = new Headers();
  const invalid = { kind: 'invalid-response', reason: 'schema', status: 200, headers };
  const response = { status: 200, headers, mediaType };
  const body = { counts: { 'private/key': 'private-value' } };
  const decode = (body: unknown) =>
    sdk.decodeReadOneResponse({ ...response, body }, { responseDiagnostics: true });
  assert.deepEqual(sdk.decodeReadOneResponse({ ...response, body }), invalid);
  const failure = decode(body);
  // A representation mismatch bypasses Ajv, even after the same validator failed.
  assert.deepEqual(decode(undefined), invalid);
  assert.equal(decode({ counts: { key: 1 } }).kind, 'http');
  assert.deepEqual(decode({ [unsafeName]: 'private-value' }), {
    ...invalid,
    diagnostic: { operationId: 'readOne', keyword: 'type' },
  });

  const transport = {
    baseUrl: 'https://fixture.invalid/?token=private',
    fetch: async () => Response.json({ 'private/key': 'private-value' }),
  };
  const checked = await sdk.readTwo(sdk.createClient(transport));
  assert.ok(checked.kind === 'invalid-response');
  assert.equal('diagnostic' in checked, false);
  const diagnosed = await sdk.readTwo(
    sdk.createClient({ ...transport, responseDiagnostics: true }),
  );
  assert.ok(diagnosed.kind === 'invalid-response');
  assert.deepEqual(diagnosed.diagnostic, {
    operationId: 'readTwo',
    keyword: 'additionalProperties',
    schemaPath: '#/additionalProperties',
  });
  assert.deepEqual(failure, {
    ...invalid,
    diagnostic: {
      operationId: 'readOne',
      keyword: 'type',
      schemaPath: '#/properties/counts/additionalProperties/type',
    },
  });
});
