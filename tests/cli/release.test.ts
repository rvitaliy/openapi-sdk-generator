import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';
import { publicationNeeded, verifyPackage } from '../../scripts/release.ts';

const source = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;
const manifest = { ...source, version: '1.2.3' };

// SDK-SCN-006
void test('the release tag identifies the public generator on its canonical registry', () => {
  assert.equal(verifyPackage(manifest, 'v1.2.3'), '1.2.3');
  assert.ok(publicationNeeded('1.10.0', { '1.9.9': {}, '2.0.0-beta.1': {} }));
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

// SDK-SCN-012
void test('CI and release verification check locked actions before installing build tools', () => {
  const workflows = new URL('../../.github/workflows/', import.meta.url);
  const lock = parse(readFileSync(new URL('actions.lock', workflows), 'utf8'));
  for (const file of ['ci.yml', 'publish.yml']) {
    const workflow = parse(readFileSync(new URL(file, workflows), 'utf8'));
    const steps: { run?: string; uses?: string; 'continue-on-error'?: boolean }[] =
      workflow.jobs.verify.steps;
    const check = steps.findIndex((step) =>
      step.run?.split('\n').includes('gh actions-lock --verify --fail-on-warning'),
    );
    const setup = steps.findIndex((step) => step.uses?.startsWith('jdx/mise-action@'));
    assert.ok(check >= 0 && check < setup, file);
    assert.equal(steps[check]?.['continue-on-error'], undefined);
    assert.ok(lock.workflows[`.github/workflows/${file}`]?.length > 0, file);
  }
});
