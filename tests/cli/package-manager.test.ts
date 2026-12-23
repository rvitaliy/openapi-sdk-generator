import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import manifest from '../../package.json' with { type: 'json' };

void test('repository scripts require the pinned pnpm even when devEngines is ignored', () => {
  const { name, version, onFail } = manifest.devEngines.packageManager;
  assert.equal(name, 'pnpm');
  assert.equal(onFail, 'error');
  assert.equal(manifest.packageManager, `pnpm@${version}`);
  const script = fileURLToPath(new URL('../../scripts/require-pnpm.ts', import.meta.url));
  const check = (agent: string) =>
    spawnSync(process.execPath, [script], {
      encoding: 'utf8',
      env: { ...process.env, npm_config_user_agent: agent },
    });

  assert.equal(check(`pnpm/${version} npm/? node/?`).status, 0);
  for (const agent of ['npm/11', 'yarn/1', 'bun/1', 'pnpm/0.0.1', '']) {
    const result = check(agent);
    assert.equal(result.status, 1, agent);
    assert.ok(result.stderr.includes(manifest.packageManager), agent);
  }
});
