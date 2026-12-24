import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  linkSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { publicationNeeded, verifyArchive, verifyPackage } from '../../scripts/release.ts';

const source = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;
const manifest = { ...source, version: '1.2.3' };

// SDK-SCN-006
void test('the release tag identifies the public generator on its canonical registry', () => {
  assert.equal(verifyPackage(manifest, 'v1.2.3'), '1.2.3');
  assert.ok(publicationNeeded('1.10.0', { '1.9.9': {}, '2.0.0-beta.1': {} }));
});

// SDK-SCN-015
void test('the release digest covers exactly the reviewed regular files and matching manifest', () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'openapi-release-'));
  mkdirSync(join(root.path, 'package/dist'), { recursive: true });
  const files = [
    'package/package.json',
    'package/dist/generate.js',
    'package/dist/generate.d.ts',
    'package/dist/runtime.ts',
    'package/dist/projection-runtime.ts',
    'package/README.md',
    'package/LICENSE',
  ];
  for (const file of files) writeFileSync(join(root.path, file), '');
  writeFileSync(join(root.path, 'package/package.json'), JSON.stringify(manifest));
  const pack = (paths: string[]) =>
    execFileSync('tar', ['-czf', '-', ...paths], {
      cwd: root.path,
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
  const archive = pack(files);
  assert.equal(
    verifyArchive(archive, 'v1.2.3'),
    createHash('sha256').update(archive).digest('hex'),
  );
  assert.throws(() => verifyArchive(archive, 'v1.2.4'), /Release tag/u);

  writeFileSync(join(root.path, 'package/extra file'), '');
  for (const paths of [
    files.slice(0, -1),
    [...files, 'package/LICENSE'],
    [...files, 'package/extra file'],
  ]) {
    const invalid = pack(paths);
    assert.throws(() => verifyArchive(invalid, 'v1.2.3'), /archive contents/u);
  }
  const license = join(root.path, 'package/LICENSE');
  unlinkSync(license);
  symlinkSync('README.md', license);
  assert.throws(() => verifyArchive(pack(files), 'v1.2.3'), /regular files/u);
  unlinkSync(license);
  linkSync(join(root.path, 'package/README.md'), license);
  assert.throws(() => verifyArchive(pack(files), 'v1.2.3'), /regular files/u);
});

// SDK-SCN-007
void test('malformed versions, alternative destinations and downgrades fail closed', () => {
  for (const version of ['1.2.3-rc.1', '01.2.3', '1.2', '1.2.3+build', '1.2.3\n']) {
    assert.throws(() => verifyPackage({ ...manifest, version }, 'v' + version));
  }
  for (const tag of ['1.2.3', 'v1.2.4', 'v1.2.3/extra'])
    assert.throws(() => verifyPackage(manifest, tag));
  for (const changes of [
    { private: true },
    { name: 'other-package' },
    { repository: {} },
    { publishConfig: { access: 'public', registry: 'https://example.invalid/' } },
    { publishConfig: { access: 'public', registry: 'https://registry.npmjs.org/', tag: 'latest' } },
  ])
    assert.throws(() => verifyPackage({ ...manifest, ...changes }, 'v1.2.3'));
  assert.equal(publicationNeeded('1.2.3', { '1.2.3': {} }), false);
  assert.throws(() => publicationNeeded('1.9.9', { '1.10.0': {} }), /older/u);
  for (const unavailable of [undefined, [], {}, { '0.0.0-stage': {} }]) {
    assert.throws(() => publicationNeeded('1.2.3', unavailable));
  }
});

// SDK-SCN-008
void test('manual verification and repository code run without publishing credentials', () => {
  const workflow = parse(
    readFileSync(new URL('../../.github/workflows/publish.yml', import.meta.url), 'utf8'),
  );
  assert.deepEqual(workflow.on, { release: { types: ['released'] }, workflow_dispatch: null });
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  const { verify, publish } = workflow.jobs;
  assert.equal(verify.permissions, undefined);
  assert.equal(publish.needs, 'verify');
  assert.equal(publish.environment, 'npm');
  assert.deepEqual(publish.permissions, { contents: 'read', 'id-token': 'write' });
  assert.match(publish.if, /github\.event_name == 'release'/u);
  assert.match(publish.if, /github\.triggering_actor == github\.repository_owner/u);
  assert.match(publish.if, /needs\.verify\.outputs\.publish == 'true'/u);
  assert.doesNotMatch(
    JSON.stringify(publish.steps),
    /actions\/checkout|NPM_TOKEN|NODE_AUTH_TOKEN/u,
  );
});

// SDK-SCN-016
void test('the read-only confirmation checks both the download and npm provenance', () => {
  const { confirm } = parse(
    readFileSync(new URL('../../.github/workflows/publish.yml', import.meta.url), 'utf8'),
  ).jobs;
  assert.deepEqual(confirm.needs, ['verify', 'publish']);
  assert.deepEqual(confirm.permissions, {});
  const [download, provenance] = confirm.steps;
  assert.match(download.run, /sha256sum --check --strict/u);
  assert.equal(provenance.env.VERSION, '${{ needs.verify.outputs.version }}');
  assert.match(provenance.run, /\.dist\.attestations\.provenance\.predicateType/u);
  assert.match(provenance.run, /exit 1/u);
  assert.equal(provenance['continue-on-error'], undefined);
  assert.doesNotMatch(JSON.stringify(confirm.steps), /npm publish|actions\/checkout/u);
});

// SDK-SCN-012, SDK-SCN-032
void test('CI and release verification check locked actions and pin the same build tools', () => {
  const workflows = new URL('../../.github/workflows/', import.meta.url);
  const lock = parse(readFileSync(new URL('actions.lock', workflows), 'utf8'));
  const toolchains = [];
  for (const file of ['ci.yml', 'publish.yml']) {
    const workflow = parse(readFileSync(new URL(file, workflows), 'utf8'));
    const steps: {
      run?: string;
      uses?: string;
      with?: { version: string; sha256: string };
      'continue-on-error'?: boolean;
    }[] = workflow.jobs.verify.steps;
    const check = steps.findIndex((step) =>
      step.run?.split('\n').includes('gh actions-lock --verify --fail-on-warning'),
    );
    const setup = steps.findIndex((step) => step.uses?.startsWith('jdx/mise-action@'));
    assert.ok(check >= 0 && check < setup, file);
    assert.equal(steps[check]?.['continue-on-error'], undefined);
    const mise = steps[setup];
    assert.ok(mise?.uses && mise.with, file);
    assert.equal(mise['continue-on-error'], undefined);
    assert.ok(lock.workflows[`.github/workflows/${file}`]?.includes(mise.uses), file);
    assert.match(mise.with.version, /^\d{4}\.\d+\.\d+$/u, file);
    assert.match(mise.with.sha256, /^[0-9a-f]{64}$/u, file);
    toolchains.push({ runner: workflow.jobs.verify['runs-on'], mise });
  }
  assert.deepEqual(toolchains[0], toolchains[1]);
});
