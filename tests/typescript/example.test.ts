import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { generateClient } from '../../src/index.ts';

// SDK-SCN-004
void test('the quickstart client handles the documented outcomes and rejects malformed data', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'observatory-example-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const output = join(root, 'sdk');
  const input = join(import.meta.dirname, '..', '..', 'examples', 'observatory.yaml');
  assert.equal(await generateClient({ input, output, packageName: 'observatory-sdk' }), 1);
  const { createClient, getStar } = await import(pathToFileURL(join(output, 'index.js')).href);
  const call = (response: Response) => {
    const client = createClient({
      baseUrl: 'https://example.invalid',
      fetch: async (request: Request) => {
        assert.equal(request.url, 'https://example.invalid/stars/vega');
        return response;
      },
    });
    return getStar(client, { path: { id: 'vega' } });
  };
  const star = await call(Response.json({ name: 'Vega', magnitude: 0.03 }));
  assert.equal(star.kind, 'http');
  assert.equal(star.status, 200);
  assert.equal(star.body.name, 'Vega');
  const missing = await call(new Response(null, { status: 404 }));
  assert.equal(missing.kind, 'http');
  assert.equal(missing.status, 404);
  assert.equal(missing.body, undefined);
  const malformed = await call(Response.json({ name: 'Vega', magnitude: 'unknown' }));
  assert.equal(malformed.kind, 'invalid-response');
});
