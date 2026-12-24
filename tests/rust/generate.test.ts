import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { generateClient } from '../../src/index.ts';

async function workspace(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'openapi-rust-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'openapi.json');
  const output = join(root, 'fetch');
  const rust = join(root, 'rust');
  const write = (paths: object) => writeFile(input, JSON.stringify({ openapi: '3.2.1', paths }));
  return { input, output, rust, write };
}

const record = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  additionalProperties: false,
  required: Object.keys(properties),
});
const fields = record({ requestId: { type: 'string' } });
const content = (schema: object) => ({ 'application/json': { schema } });
function post(operationId: string, status: string, response: object, request: object = fields) {
  return {
    post: {
      operationId,
      requestBody: { required: true, content: content(request) },
      responses: { [status]: { description: 'Success', content: content(response) } },
    },
  };
}

// SDK-SCN-010
void test('one document generates the selected Rust operations, typed bodies and a checked lookup', async (t) => {
  const { input, output, rust, write } = await workspace(t);
  const options = {
    input,
    output,
    sourceOnly: true,
    target: 'all' as const,
    rust: {
      transport: 'external' as const,
      output: rust,
      operations: {
        createItem: { request: 'CreateItem', response: 'Receipt' },
        findItem: { lookupOf: 'createItem' },
      },
    },
  };
  const receipt = record({ wasCreated: { type: 'boolean' } });
  const paths = {
    '/create': post('createItem', '201', receipt),
    '/result': post(
      'findItem',
      '200',
      record({ originalStatus: { type: 'number', const: 201 }, result: receipt }),
    ),
    '/other': post('other', '200', fields),
  };
  await write(paths);
  assert.equal(await generateClient(options), 3);
  const file = join(rust, 'mod.rs');
  const source = await readFile(file, 'utf8');
  assert.match(
    source,
    /CREATE_ITEM: Endpoint = Endpoint \{\s+method: &Method::POST,\s+path: "\/create",\s+success: &\[201\]/u,
  );
  assert.match(source, /struct CreateItem<'a> \{\s+pub\(crate\) request_id: &'a str/u);
  assert.match(
    source,
    /deny_unknown_fields\)\]\s+pub\(crate\) struct Receipt \{\s+pub\(crate\) was_created: bool/u,
  );
  assert.match(source, /struct LookupResult<T>/u);
  assert.doesNotMatch(source, /OTHER/u);
  await generateClient({ ...options, check: true });
  await write({
    ...paths,
    '/result': post('findItem', '200', record({ originalStatus: { const: 200 }, result: receipt })),
  });
  await assert.rejects(generateClient(options), /Incompatible Rust lookup/u);
  assert.equal(await readFile(file, 'utf8'), source);
  await write(paths);
  await writeFile(file, source + '// local edit\n');
  await assert.rejects(generateClient({ ...options, check: true }), /Output conflict: mod.rs/u);
  await assert.rejects(generateClient(options), /Output conflict: mod.rs/u);
});

void test('rejects missing operations, optional fields and unsupported Rust routes', async (t) => {
  const { input, output, rust, write } = await workspace(t);
  const generate = () =>
    generateClient({
      input,
      output,
      sourceOnly: true,
      target: 'all' as const,
      rust: {
        transport: 'external' as const,
        output: rust,
        operations: { save: { request: 'Save' } },
      },
    });
  await write({ '/save': post('renamed', '200', fields) });
  await assert.rejects(generate(), /Unknown Rust operation save/u);
  await write({ '/save': post('save', '200', fields, { ...fields, required: [] }) });
  await assert.rejects(generate(), /Expected a closed Rust DTO/u);
  await write({
    '/save': {
      ...post('save', '200', fields),
      parameters: [{ name: 'q', in: 'query', schema: { type: 'string' } }],
    },
  });
  await assert.rejects(generate(), /Unsupported Rust operation save/u);
});

void test('shared Rust models agree on nullable strings and tagged authorization variants', async (t) => {
  const { input, output, rust, write } = await workspace(t);
  const options = {
    input,
    output,
    sourceOnly: true,
    target: 'all' as const,
    rust: {
      transport: 'external' as const,
      output: rust,
      operations: { send: { request: 'Send' }, retry: { request: 'Send' } },
    },
  };
  const request = record({
    cursor: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    authorization: {
      anyOf: [
        record({ kind: { const: 'INTERACTIVE' }, permit: { type: 'string' } }),
        record({ kind: { const: 'SYSTEM_INTENT' }, intentId: { type: 'string' } }),
      ],
    },
  });
  const send = post('send', '200', fields, request);
  await write({ '/send': send, '/retry': post('retry', '200', fields, request) });
  await generateClient(options);
  const source = await readFile(join(rust, 'mod.rs'), 'utf8');
  assert.equal(source.match(/struct Send<'a>/gu)?.length, 1);
  assert.match(source, /cursor: Option<&'a str>/u);
  assert.match(source, /SystemIntent \{ intent_id: &'a str \}/u);
  await write({ '/send': send, '/retry': post('retry', '200', fields) });
  await assert.rejects(generateClient(options), /Conflicting Rust DTO Send/u);
});

void test('nested Rust DTOs check shared schemas and preserve literal names and required nulls', async (t) => {
  const { input, output, rust, write } = await workspace(t);
  const generate = () =>
    generateClient({
      input,
      output,
      sourceOnly: true,
      target: 'all' as const,
      rust: {
        transport: 'external' as const,
        output: rust,
        operations: {
          close: { request: 'Command', response: 'Period' },
          deliver: {
            request: 'Delivery',
            response: 'DeliveryResult',
            names: {
              DeliveryCommand: 'Command',
              DeliveryResultValue: 'Period',
            },
          },
        },
      },
    });
  const period = record({
    format: { type: 'string', enum: ['ARCHIVE_ZIP_V2', 'ARCHIVE_TEXT_V1'] },
    teamScope: { type: 'array', items: { type: 'string' } },
    published: { type: 'boolean', const: false },
    previous: { anyOf: [fields, { type: 'null' }] },
  });
  const paths = (command: object, result: object) => ({
    '/close': post('close', '200', period, fields),
    '/deliver': post(
      'deliver',
      '200',
      {
        anyOf: [
          record({ status: { const: 'OK' }, value: result }),
          record({ status: { const: 'UNKNOWN' } }),
        ],
      },
      record({ command }),
    ),
  });
  await write(paths(fields, period));
  await generate();
  const source = await readFile(join(rust, 'mod.rs'), 'utf8');
  assert.equal(source.match(/struct Command<'a>/gu)?.length, 1);
  assert.match(source, /command: Command<'a>/u);
  assert.match(source, /tag = "status"/u);
  assert.match(source, /ArchiveZipV2 => "ARCHIVE_ZIP_V2",/u);
  assert.match(source, /team_scope: Vec<String>/u);
  assert.match(source, /deserialize_with = "require_false"/u);
  assert.match(
    source,
    /deserialize_with = "nullable_object"\)\]\s+pub\(crate\) previous: Option<PeriodPrevious>/u,
  );
  await write(paths(record({ other: { type: 'string' } }), period));
  await assert.rejects(generate(), /Conflicting Rust DTO Command/u);
  await write(paths(fields, fields));
  await assert.rejects(generate(), /Conflicting Rust DTO Period/u);
});

void test('ABSENT is exclusive to the lookup and all other cases must match submit', async (t) => {
  const { input, output, rust, write } = await workspace(t);
  const generate = () =>
    generateClient({
      input,
      output,
      sourceOnly: true,
      target: 'all' as const,
      rust: {
        transport: 'external' as const,
        output: rust,
        operations: {
          submit: {},
          lookup: { response: 'SearchOutcome', absentLookupOf: 'submit' },
        },
      },
    });
  const denied = record({ kind: { const: 'DENIED' }, code: { type: 'string' } });
  const absent = record({ kind: { const: 'ABSENT' }, keyHash: { type: 'string' } });
  const paths = (submit: object[], lookup: object[]) => ({
    '/submit': post('submit', '200', { anyOf: submit }),
    '/lookup': post('lookup', '200', { anyOf: lookup }),
  });
  await write(paths([denied], [denied, absent]));
  await generate();
  await write(paths([denied, absent], [denied, absent]));
  await assert.rejects(generate(), /Incompatible Rust ABSENT lookup/u);
  await write(paths([denied], [denied]));
  await assert.rejects(generate(), /Incompatible Rust ABSENT lookup/u);
  await write(paths([denied], [record({ kind: { const: 'DENIED' } }), absent]));
  await assert.rejects(generate(), /Incompatible Rust ABSENT lookup/u);
});

void test('binds Rust routes to shared header types and rejects unsupported requirements', async (t) => {
  const { input, output, rust, write } = await workspace(t);
  const generate = () =>
    generateClient({
      input,
      output,
      sourceOnly: true,
      target: 'all' as const,
      rust: {
        transport: 'external' as const,
        output: rust,
        headerSignatures: {
          'idempotency-key,x-scope': 'Scope',
          'idempotency-key,x-trace?': 'Trace',
          'x-trace?': 'TraceOnly',
        },
        operations: { save: {}, replace: {}, lookup: {}, drain: {} },
      },
    });
  const header = (name: string, required = true) => ({
    name,
    required,
    in: 'header',
    schema: { type: 'string' },
  });
  const key = header('Idempotency-Key');
  const permit = header('X-Scope');
  const grant = header('X-Trace', false);
  const route = (id: string, ...parameters: readonly object[]) => ({
    ...post(id, '200', fields),
    parameters,
  });
  const paths = {
    '/save': route('save', key, permit),
    '/replace': route('replace', permit, header('idempotency-key')),
    '/lookup': route('lookup', key, grant),
    '/drain': route('drain', grant),
  };
  await write(paths);
  await generate();
  const source = await readFile(join(rust, 'mod.rs'), 'utf8');
  assert.match(source, /SAVE: ScopeRoute/u);
  assert.match(source, /REPLACE: ScopeRoute/u);
  assert.match(source, /LOOKUP: TraceRoute/u);
  assert.equal(source.match(/struct ScopeHeaders/gu)?.length, 1);
  assert.match(
    source,
    /struct TraceHeaders<'a> \{\s+pub\(crate\) idempotency_key: &'a str,\s+pub\(crate\) x_trace: Option<&'a str>/u,
  );
  assert.match(
    source,
    /#\[derive\(Clone, Copy, Default\)\]\s+pub\(crate\) struct TraceOnlyHeaders/u,
  );
  assert.equal(source.match(/derive\(Clone, Copy, Default\)/gu)?.length, 1);
  for (const invalid of [
    header('X-Trace'),
    header('Idempotency-Key', false),
    header('Unknown'),
    { ...key, schema: { type: 'integer' } },
  ]) {
    await write({ ...paths, '/save': route('save', invalid) });
    await assert.rejects(generate(), /Unsupported Rust operation save/u);
  }
});

// SDK-SCN-025
void test('invalid pattern syntax leaves both generated targets untouched', async (t) => {
  const { input, output, write } = await workspace(t);
  const options = { input, output, target: 'all' as const, sourceOnly: true };
  const strict = { ...options, rust: { validation: 'strict' as const } };
  const save = (pattern: string) =>
    write({
      '/stations': post('save', '201', record({ code: { type: 'string', pattern } })),
    });
  await save('^a+$');
  await generateClient(strict);
  await save('(?');
  await assert.rejects(generateClient(strict), /Invalid JSON Schema pattern.*save/u);
  await save('^a+$');
  await generateClient({ ...strict, check: true });
  await save('(?=a)b');
  await generateClient(strict);
  await generateClient({ ...strict, check: true });
  await generateClient(options);
  await generateClient({ ...options, check: true });
});

// SDK-SCN-011
void test('combined checks preserve edited files and reject overlapping or reused directories', async (t) => {
  const { input, output, write } = await workspace(t);
  const options = { input, output, target: 'all' as const, sourceOnly: true };
  await write({ '/stations': post('save', '201', fields) });
  for (const rustDir of [output, join(output, 'nested'), join(output, '..')]) {
    await assert.rejects(
      generateClient({ ...options, rust: { output: rustDir } }),
      /non-overlapping/u,
    );
  }
  await generateClient(options);
  await generateClient({ ...options, check: true });
  const rust = join(output, 'rust');
  const typescript = join(output, 'typescript');
  await assert.rejects(generateClient({ input, output: rust }), /separate output/u);
  await assert.rejects(
    generateClient({ input, output: typescript, target: 'rust' }),
    /separate output/u,
  );
  const file = join(rust, 'mod.rs');
  const code = await readFile(file, 'utf8');
  await writeFile(file, code + '// manual\n');
  await assert.rejects(generateClient({ ...options, check: true }), /Output conflict/u);
  assert.equal(await readFile(file, 'utf8'), code + '// manual\n');
  await writeFile(file, code);
  await writeFile(join(typescript, 'index.ts'), 'changed');
  await assert.rejects(generateClient({ ...options, check: true }), /Output conflict/u);
  assert.equal(await readFile(join(typescript, 'index.ts'), 'utf8'), 'changed');
});

void test('standalone Rust validates selections and borrows only when a field needs a lifetime', async (t) => {
  const { input, output, write } = await workspace(t);
  const request = record({ active: { type: 'boolean' } });
  const save = post('save', '201', fields, request);
  const options = { input, output, target: 'rust' as const };
  await write({ '/save': save, '/remove': post('remove', '200', fields) });
  assert.equal(await generateClient({ ...options, rust: { operations: { save: {} } } }), 1);
  const source = await readFile(join(output, 'mod.rs'), 'utf8');
  assert.match(source, /struct SaveRequest \{/u);
  assert.doesNotMatch(source, /RemoveRequest/u);
  await assert.rejects(generateClient({ ...options, sourceOnly: true }), /TypeScript options/u);
  await assert.rejects(generateClient({ ...options, rust: { operations: {} } }), /at least one/u);
  await assert.rejects(generateClient({ input, output, rust: {} }), /require target/u);
  await write({ '/save': save, '/decode': post('decodeSave', '200', fields) });
  await assert.rejects(generateClient(options), /Conflicting Rust function/u);
  await write({
    '/save': post('save', '201', record({ type: { type: 'string' }, type_: { type: 'string' } })),
  });
  await assert.rejects(generateClient(options), /Conflicting Rust fields.*type.*type_/u);
  await write({ '/save': save });
  await assert.rejects(
    generateClient({ ...options, rust: { operations: { save: { response: 'Result' } } } }),
    /Invalid Rust model/u,
  );
  assert.equal(await readFile(join(output, 'mod.rs'), 'utf8'), source);
});

// SDK-SCN-017, SDK-SCN-019
void test('Rust selection follows only reachable schemas and rejects invalid paths before writing', async (t) => {
  const { input, output, write } = await workspace(t);
  const options = {
    input,
    output,
    target: 'rust' as const,
    rust: { operations: { listItems: {} } },
  };
  const path = '/.well-known/items.json';
  const ref = { $ref: '#/components/schemas/Item' };
  const get = {
    operationId: 'listItems',
    responses: {
      200: { description: 'List', content: content(record({ first: ref, last: ref })) },
    },
  };
  const contract = (Item: object) =>
    writeFile(
      input,
      JSON.stringify({
        openapi: '3.1.0',
        paths: {
          [path]: { get, trace: { operationId: 'traceItems' } },
          '/other': post('other', '200', { $ref: '#/components/schemas/Missing' }),
        },
        components: { schemas: { Item, Ignored: { unsupported: true } } },
      }),
    );
  await contract(record({ use: { type: 'string' }, archived: { type: 'boolean', const: false } }));
  assert.equal(await generateClient(options), 1);
  await generateClient({ ...options, check: true });
  const file = join(output, 'mod.rs');
  const source = await readFile(file, 'utf8');
  assert.match(source, /url\.set_path\("\/\.well-known\/items\.json"\)/u);
  assert.equal(source.match(/use_: String/gu)?.length, 2);
  assert.equal(source.match(/archived: bool/gu)?.length, 2);
  assert.doesNotMatch(source, /trace_items|other/u);
  await assert.rejects(generateClient({ ...options, target: 'all' }), /TRACE/u);
  await contract(record({ id: { $ref: '#/components/schemas/Unknown' } }));
  await assert.rejects(
    generateClient(options),
    /Unresolved reference.*Unknown.*Item\/properties\/id\/\$ref.*listItems/u,
  );
  await contract(record({ next: ref }));
  await assert.rejects(
    generateClient(options),
    /Recursive Rust reference.*Item.*properties\/next\/\$ref.*listItems/u,
  );
  await contract(record({ weight: { type: 'number' } }));
  await assert.rejects(
    generateClient(options),
    /Weight.*number.*listItems.*responses\/200.*schema/u,
  );
  for (const unsafe of [
    '//host.invalid',
    '/a//b',
    '/./here',
    '/../up',
    '/%2E%2e/up',
    '/a%2fb',
    '/a\\b',
    '/a?b',
    '/a#b',
  ]) {
    await write({
      [unsafe]: {
        get: { operationId: 'listItems', responses: { 204: { description: 'No data' } } },
      },
    });
    await assert.rejects(
      generateClient(options),
      /Unsupported.*(?:path item|Rust operation).*listItems/u,
      unsafe,
    );
  }
  assert.equal(await readFile(file, 'utf8'), source);
});

void test('rejects ambiguous parameter names, non-string queries and shared helper collisions', async (t) => {
  const { input, output, write } = await workspace(t);
  const options = {
    input,
    output,
    target: 'rust' as const,
    rust: { transport: 'portable' as const },
  };
  const parameter = (name: string, type = 'string') => ({ name, in: 'query', schema: { type } });
  const route = post('send', '201', fields);
  await write({ '/send': { ...route, parameters: [parameter('page-id'), parameter('page_id')] } });
  await assert.rejects(generateClient(options), /conflicting Rust query field send.page_id/u);
  await write({ '/send': { ...route, parameters: [parameter('page', 'integer')] } });
  await assert.rejects(generateClient(options), /send.*string query parameter page/u);
  await write({
    '/send': { ...route, parameters: [{ ...parameter('X-Count', 'integer'), in: 'header' }] },
  });
  await assert.rejects(generateClient(options), /send.*string headers/u);
  await write({ '/send': route });
  for (const response of ['SendOutcome', 'RawResponse', 'PrepareError', 'PreparedRequest']) {
    await assert.rejects(
      generateClient({ ...options, rust: { ...options.rust, operations: { send: { response } } } }),
      /Conflicting Rust type/u,
    );
  }
});

// SDK-SCN-031
void test('diagnose overlapping string alternatives before updating a combined client', async (t) => {
  const { input, output, write } = await workspace(t);
  const options = {
    input,
    output,
    target: 'all' as const,
    sourceOnly: true,
    rust: { transport: 'ureq' as const },
  };
  const contract = (mode: string) => {
    const selector = {
      oneOf: [
        { type: 'string', pattern: '^ST-' },
        { type: 'string', enum: [mode] },
      ],
    };
    return write({ '/save': post('save', '200', fields, record({ selector })) });
  };
  await contract('automatic');
  await generateClient(options);
  await contract('ST-42');
  await assert.rejects(generateClient(options), /Ambiguous.*selector\/oneOf\/1.*save/u);
  await contract('automatic');
  await generateClient({ ...options, check: true });
});

// SDK-SCN-027
void test('reserve the ureq send helper only in modules that emit it', async (t) => {
  const { input, output, write } = await workspace(t);
  await write({ '/send': post('sendUreq', '201', fields) });
  const options = { input, output, target: 'rust' as const };
  await generateClient({ ...options, rust: { transport: 'portable' } });
  const file = join(output, 'mod.rs');
  const before = await readFile(file, 'utf8');
  await assert.rejects(
    generateClient({ ...options, rust: { transport: 'ureq' } }),
    /Conflicting Rust function send_ureq/u,
  );
  assert.equal(await readFile(file, 'utf8'), before);
});
