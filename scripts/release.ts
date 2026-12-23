import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';

const packageName = '@vitaliy.ryaboy/openapi-sdk-generator';
const registry = 'https://registry.npmjs.org/';
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const releaseFiles = [
  'package/LICENSE',
  'package/README.md',
  'package/dist/generate.d.ts',
  'package/dist/generate.js',
  'package/dist/projection-runtime.ts',
  'package/dist/runtime.ts',
  'package/package.json',
];

export function verifyPackage(manifest: unknown, tag: string): string {
  assert.ok(manifest && typeof manifest === 'object');
  const data = manifest as Record<string, unknown>;
  assert.equal(data.name, packageName, 'Unexpected npm package');
  const version = data.version;
  assert.ok(typeof version === 'string' && stable.test(version), 'Expected a stable version');
  assert.equal(tag, 'v' + version, 'Release tag must match the package version');
  assert.deepEqual(data.publishConfig, { access: 'public', registry });
  assert.deepEqual(data.repository, {
    type: 'git',
    url: 'git+https://github.com/rvitaliy/openapi-sdk-generator.git',
  });
  assert.ok(data.private === undefined || data.private === false);
  return version;
}

export function verifyArchive(archive: Buffer, tag: string): string {
  const tar = (...args: string[]) =>
    execFileSync('tar', args, { input: archive, encoding: 'utf8' });
  const files = tar('-tzf', '-').replace(/\n$/u, '').split('\n');
  assert.deepEqual(files.toSorted(), releaseFiles, 'Unexpected release archive contents');

  // Read only the file type from verbose output. Owner, size and date columns vary by platform.
  const entries = tar('-tvzf', '-').replace(/\n$/u, '').split('\n');
  assert.ok(
    entries.length === files.length && entries.every((entry) => entry.startsWith('-')),
    'Release archive must contain only regular files',
  );
  verifyPackage(JSON.parse(tar('-xOzf', '-', 'package/package.json')), tag);
  return createHash('sha256').update(archive).digest('hex');
}

export function publicationNeeded(candidate: string, versions: unknown): boolean {
  assert.ok(stable.test(candidate));
  assert.ok(versions && typeof versions === 'object' && !Array.isArray(versions));
  const published = Object.keys(versions).filter((v) => stable.test(v));
  assert.ok(published.length > 0, 'Cannot establish the existing npm version');
  if (published.includes(candidate)) return false;
  const parts = candidate.split('.').map(BigInt);
  for (const previous of published) {
    const old = previous.split('.').map(BigInt);
    const difference = parts.findIndex((value, i) => value !== old[i]);
    assert.ok(parts[difference]! > old[difference]!, 'Refusing to publish an older version');
  }
  return true;
}

if (import.meta.main) {
  const {
    GITHUB_OUTPUT: output,
    GITHUB_EVENT_NAME: event,
    GITHUB_REF: ref,
    RELEASE_TAG: tag,
  } = process.env;
  assert.ok(output);
  const rehearsal = event === 'workflow_dispatch';
  if (rehearsal) assert.equal(ref, 'refs/heads/main');
  else {
    assert.equal(event, 'release');
    assert.ok(tag);
    assert.equal(ref, 'refs/tags/' + tag);
  }
  const source = JSON.parse(readFileSync('package.json', 'utf8')) as Record<string, unknown>;
  const expectedTag = rehearsal ? 'v' + String(source.version) : tag!;
  const version = verifyPackage(source, expectedTag);
  const file = 'dist/vitaliy.ryaboy-openapi-sdk-generator-' + version + '.tgz';
  const digest = verifyArchive(readFileSync(file), expectedTag);

  const response = await fetch(registry + encodeURIComponent(packageName), {
    signal: AbortSignal.timeout(20000),
    headers: { 'cache-control': 'no-cache' },
  });
  assert.ok(response.ok, 'Cannot read npm package metadata: ' + response.status);
  const metadata = (await response.json()) as { name: string; versions: unknown };
  assert.equal(metadata.name, packageName);
  const needed = publicationNeeded(version, metadata.versions);
  const publish = !rehearsal && needed;
  console.log({ version, digest, rehearsal, publish });
  appendFileSync(
    output,
    'file=' + file + '\nsha256=' + digest + '\nversion=' + version + '\npublish=' + publish + '\n',
  );
}
