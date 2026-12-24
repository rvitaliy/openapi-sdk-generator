import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { generateClient } from '../../src/index.ts';

const run = promisify(execFile);

// SDK-SCN-001
void test('the packed generator exposes its ESM API and executable CLI to a standalone consumer', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'openapi-generator-package-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const source = dirname(dirname(import.meta.dirname));
  const sourceModules = join(source, 'node_modules');
  const staging = join(root, 'staging');
  const consumer = join(root, 'observatory');
  const modules = join(consumer, 'node_modules');
  const installed = join(modules, '@vitaliy.ryaboy', 'openapi-sdk-generator');
  const bin = join(modules, '.bin');
  await Promise.all([
    mkdir(join(staging, 'scripts'), { recursive: true }),
    mkdir(installed, { recursive: true }),
    mkdir(bin, { recursive: true }),
  ]);

  // An isolated prepack cannot read stale dist or mutate the project during parallel checks.
  await Promise.all([
    cp(join(source, 'src'), join(staging, 'src'), { recursive: true }),
    ...['build-package.ts', 'scripts/require-pnpm.ts', 'package.json', 'README.md', 'LICENSE'].map(
      (file) => copyFile(join(source, file), join(staging, file)),
    ),
    symlink(sourceModules, join(staging, 'node_modules'), 'dir'),
  ]);
  const archive = join(root, 'generator.tgz');
  await run('pnpm', ['pack', '--silent', '--out', archive], { cwd: staging });
  await run('tar', ['-xzf', archive, '--strip-components=1', '-C', installed]);

  assert.deepEqual((await readdir(installed)).toSorted(), [
    'LICENSE',
    'README.md',
    'dist',
    'package.json',
  ]);
  assert.deepEqual((await readdir(join(installed, 'dist'))).toSorted(), [
    'generate.d.ts',
    'generate.js',
    'projection-runtime.ts',
    'runtime.ts',
  ]);
  const manifest = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8')) as {
    name: string;
    bin: { 'openapi-client': string };
    dependencies: Record<string, string>;
    scripts: Record<string, string>;
  };
  assert.equal(manifest.name, '@vitaliy.ryaboy/openapi-sdk-generator');
  for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) {
    assert.equal(manifest.scripts[hook], undefined, hook);
  }
  const cli = join(bin, 'openapi-client');
  // Resolve the dependencies already provisioned by the isolated tool's frozen install.
  await Promise.all([
    ...Object.keys(manifest.dependencies).map(async (dependency) => {
      const target = join(modules, dependency);
      await mkdir(dirname(target), { recursive: true });
      await symlink(join(sourceModules, dependency), target, 'dir');
    }),
    symlink(join(installed, manifest.bin['openapi-client']), cli),
  ]);

  const input = join(consumer, 'observatory.json');
  await writeFile(
    input,
    JSON.stringify({
      openapi: '3.1.0',
      info: { title: 'Observatory', version: '1' },
      paths: {
        '/instrument': {
          get: {
            operationId: 'readInstrument',
            responses: {
              200: {
                description: 'Instrument name',
                content: { 'application/json': { schema: { type: 'string', minLength: 2 } } },
              },
            },
          },
        },
        '/observation': {
          get: {
            operationId: 'readObservation',
            responses: {
              200: {
                description: 'Latest observation',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      additionalProperties: false,
                      required: ['catalogName'],
                      properties: {
                        catalogName: { type: 'string', minLength: 1, pattern: '^[A-Z]' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    }),
  );
  const output = join(modules, 'observatory-sdk');
  const args = ['--input', input, '--output', output, '--package-name', 'observatory-sdk'];
  const generated = await run(cli, args, { cwd: consumer });
  assert.match(generated.stdout, /^Generated 2 operations in /u);
  await run(cli, [...args, '--check'], { cwd: consumer });

  // SDK-SCN-011. Install-time Rust support shares the CLI, API and ownership checks.
  const combined = join(consumer, 'combined');
  const both = [
    'generate',
    '--input',
    input,
    '--output',
    combined,
    '--target',
    'all',
    '--rust-operation',
    'readObservation',
  ];
  await run(cli, both, { cwd: consumer });
  await run(cli, [...both, '--check'], { cwd: consumer });
  await generateClient({
    input,
    output: combined,
    target: 'all',
    rust: { operations: { readObservation: {} } },
    check: true,
  });
  const rustSource = await readFile(join(combined, 'rust', 'mod.rs'), 'utf8');
  assert.match(rustSource, /pub\(crate\) fn decode_read_observation/u);
  assert.equal((await readdir(join(combined, 'typescript'))).includes('index.js'), true);
  const pkg = JSON.parse(
    await readFile(join(combined, 'typescript', 'package.json'), 'utf8'),
  ) as Record<string, unknown>;
  assert.equal(pkg.dependencies, undefined);
  const onlyRust = join(consumer, 'only-rust');
  await run(
    cli,
    [
      '--input',
      input,
      '--output',
      onlyRust,
      '--target',
      'rust',
      '--rust-operation',
      'readObservation',
    ],
    { cwd: consumer },
  );
  assert.equal(await readFile(join(onlyRust, 'mod.rs'), 'utf8'), rustSource);
  assert.deepEqual((await readdir(onlyRust)).sort(), ['.openapi-client-files.json', 'mod.rs']);

  // SDK-SCN-018. Switching transports is visible to check mode in both APIs.
  const portable = [...both, '--rust-transport', 'portable'];
  await assert.rejects(run(cli, [...portable, '--check'], { cwd: consumer }), /outdated/u);
  assert.equal(await readFile(join(combined, 'rust', 'mod.rs'), 'utf8'), rustSource);
  await run(cli, portable, { cwd: consumer });
  await run(cli, [...portable, '--check'], { cwd: consumer });
  await generateClient({
    input,
    output: combined,
    target: 'all',
    rust: { transport: 'portable', operations: { readObservation: {} } },
    check: true,
  });
  const prepared = await readFile(join(combined, 'rust', 'mod.rs'), 'utf8');
  assert.match(prepared, /struct PreparedRequest/u);
  assert.doesNotMatch(prepared, /reqwest|ureq|tokio/iu);
  await assert.rejects(
    run(cli, [...both, '--rust-transport', 'external'], { cwd: consumer }),
    /Expected --rust-transport reqwest, portable or ureq/u,
  );
  await assert.rejects(
    run(cli, [...args, '--rust-transport', 'portable'], { cwd: consumer }),
    /Rust options require target rust or all/u,
  );

  // SDK-SCN-023, SDK-SCN-024. The installed binary and ESM configuration must agree.
  const strict = [...portable, '--rust-validation', 'strict'];
  await run(cli, [...portable, '--rust-validation', 'shape', '--check'], { cwd: consumer });
  await assert.rejects(run(cli, [...strict, '--check'], { cwd: consumer }), /outdated/u);
  assert.equal(await readFile(join(combined, 'rust', 'mod.rs'), 'utf8'), prepared);
  await run(cli, strict, { cwd: consumer });
  await run(cli, [...strict, '--check'], { cwd: consumer });
  assert.doesNotMatch(prepared, /jsonschema::/u);
  const strictPortable = await readFile(join(combined, 'rust', 'mod.rs'), 'utf8');
  assert.match(strictPortable, /jsonschema::draft202012/u);
  await assert.rejects(
    run(cli, [...both, '--rust-validation', 'unknown'], { cwd: consumer }),
    /Expected --rust-validation shape or strict/u,
  );
  await assert.rejects(
    run(cli, [...args, '--rust-validation', 'strict'], { cwd: consumer }),
    /Rust options require target rust or all/u,
  );

  // SDK-SCN-027. Check the transport change in isolation before regenerating either target.
  const strictUreq = [...both, '--rust-transport', 'ureq', '--rust-validation', 'strict'];
  const tsManifest = join(combined, 'typescript', '.openapi-client-files.json');
  const before = await readFile(tsManifest, 'utf8');
  await assert.rejects(
    run(cli, [...strictUreq, '--check'], { cwd: consumer }),
    /outdated: mod\.rs/u,
  );
  assert.equal(await readFile(join(combined, 'rust', 'mod.rs'), 'utf8'), strictPortable);
  assert.equal(await readFile(tsManifest, 'utf8'), before);
  await run(
    cli,
    ['--input', input, '--output', onlyRust, '--target', 'rust', '--rust-transport', 'ureq'],
    { cwd: consumer },
  );
  const shapeUreq = await readFile(join(onlyRust, 'mod.rs'), 'utf8');
  assert.match(shapeUreq, /fn as_ureq_request/u);
  assert.doesNotMatch(shapeUreq, /reqwest|tokio|jsonschema::/iu);

  // SDK-SCN-005. The checkout and installed CLI resolve Ajv from different depths.
  const chunks = await readdir(join(output, 'validators'));
  assert.ok(chunks.some((file) => file.startsWith('chunk-')));
  await generateClient({ input, output, packageName: 'observatory-sdk', check: true });

  await run(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
        import assert from 'node:assert/strict';
        import { generateClient } from '@vitaliy.ryaboy/openapi-sdk-generator';
        import { decodeReadObservationResponse } from 'observatory-sdk/operations/readObservation';
        import { projectReadObservationResponse } from 'observatory-sdk/projections/readObservation';

        await generateClient({
          input: process.argv[1], output: 'combined', target: 'all', check: true,
          rust: { transport: 'portable', validation: 'strict', operations: { readObservation: {} } },
        });
        await generateClient({
          input: process.argv[1], output: 'only-rust', target: 'rust', check: true,
          rust: { transport: 'ureq', validation: 'shape' },
        });
        await generateClient({
          input: process.argv[1], output: 'combined', target: 'all',
          rust: { transport: 'ureq', validation: 'strict', operations: { readObservation: {} } },
        });
        await generateClient({ input: process.argv[1], output: 'esm-sdk', packageName: 'esm-sdk' });
        const { decodeReadObservationResponse: decodeEsm } = await import('./esm-sdk/operations/readObservation.js');
        const response = {
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          mediaType: 'application/json',
          body: { catalogName: 'Pleiades', instrumentTrace: 'internal' },
        };
        assert.deepEqual(decodeEsm(response), decodeReadObservationResponse(response));
        assert.equal(decodeReadObservationResponse(response).kind, 'invalid-response');
        const projected = projectReadObservationResponse(response);
        assert.equal(projected.kind, 'http');
        assert.deepEqual(projected.body, { catalogName: 'Pleiades' });
      `,
      input,
    ],
    { cwd: consumer },
  );

  await run(cli, [...strictUreq, '--check'], { cwd: consumer });
  assert.equal(await readFile(tsManifest, 'utf8'), before);
  const checkedUreq = await readFile(join(combined, 'rust', 'mod.rs'), 'utf8');
  assert.match(checkedUreq, /fn as_ureq_request/u);
  assert.match(checkedUreq, /jsonschema::draft202012/u);
  assert.doesNotMatch(checkedUreq, /reqwest|tokio/iu);

  const updatedInput = (await readFile(input, 'utf8')).replaceAll(
    'catalogName',
    'catalogIdentifier',
  );
  await writeFile(input, updatedInput);
  await assert.rejects(run(cli, [...args, '--check'], { cwd: consumer }), /outdated/u);
});
