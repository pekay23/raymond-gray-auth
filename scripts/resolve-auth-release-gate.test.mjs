import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolveAuthReleaseGate } from './resolve-auth-release-gate.mjs';

test('production deployment requires an explicit protected gate value', () => {
  assert.equal(resolveAuthReleaseGate('true'), true);
  assert.equal(resolveAuthReleaseGate('false'), false);
  for (const value of [undefined, null, '', 'TRUE', '1', ' true ']) {
    assert.throws(() => resolveAuthReleaseGate(value));
  }
});

test('every deployment step is guarded and release prerequisites remain in order', async () => {
  const { readFile } = await import('node:fs/promises');
  const workflow = await readFile(new URL('../.github/workflows/auth-cloudflare-production.yml', import.meta.url), 'utf8');
  const steps = workflow.split('\n      - ');
  const authorization = steps.findIndex(step => step.includes('id: authorization'));
  const rollback = steps.findIndex(step => step.startsWith('name: Restore previous Worker'));
  assert.ok(authorization > 0 && rollback > authorization);
  for (const step of steps.slice(authorization + 1, rollback)) {
    assert.match(step, /if: steps\.authorization\.outputs\.enabled == 'true'/);
  }
  const required = [
    'Require successful protected staging deployment for this commit',
    'Check reviewed deployment configuration',
    'Validate production bundle',
    'Record rollback version',
    'Deploy production Worker',
    'Verify production release health',
  ];
  const positions = required.map(name => steps.findIndex(step => step.startsWith(`name: ${name}`)));
  assert.ok(positions.every((position, index) => position > authorization && (!index || position > positions[index - 1])));
  assert.match(steps[rollback], /failure\(\) && steps\.deploy\.outcome == 'success' && steps\.rollback\.outputs\.version != ''/);
});

test('rollback version selection rejects ambiguous or invalid deployments', async () => {
  const { readFile } = await import('node:fs/promises');
  const workflow = await readFile(new URL('../.github/workflows/auth-cloudflare-production.yml', import.meta.url), 'utf8');
  const rollbackStep = workflow.split('\n      - ').find(step => step.startsWith('name: Record rollback version'));
  const selector = rollbackStep?.match(/\| jq -er '([^']+)'/u)?.[1];
  assert.ok(selector, 'production rollback selector must be present');
  const version = '12345678-1234-1234-1234-123456789abc';
  const active = { created_on: '2026-01-02', versions: [{ percentage: 100, version_id: version }] };
  const cases = [
    { deployments: [active], expected: version },
    { deployments: [active, { created_on: '2026-01-01', versions: [] }], expected: version },
    { deployments: [{ ...active, versions: [{ percentage: 50, version_id: version }, { percentage: 50, version_id: version }] }] },
    { deployments: [{ ...active, versions: [{ percentage: 100, version_id: 'invalid' }] }] },
    { deployments: [] },
  ];
  for (const { deployments, expected } of cases) {
    const result = spawnSync('jq', ['-er', selector], { input: JSON.stringify(deployments), encoding: 'utf8' });
    assert.ifError(result.error);
    if (expected) {
      assert.equal(result.status, 0);
      assert.equal(result.stdout.trim(), expected);
    } else {
      assert.notEqual(result.status, 0);
    }
  }
});

test('a successful rollback verifies restored production health', async () => {
  const { readFile } = await import('node:fs/promises');
  const workflow = await readFile(new URL('../.github/workflows/auth-cloudflare-production.yml', import.meta.url), 'utf8');
  const steps = workflow.split('\n      - ');
  const restore = steps.findIndex(step => step.startsWith('name: Restore previous Worker'));
  const verify = steps.findIndex(step => step.startsWith('name: Verify restored production health'));
  assert.ok(restore > 0 && verify > restore);
  assert.match(steps[restore], /id: restore/u);
  assert.match(steps[verify], /if: always\(\) && steps\.restore\.outcome == 'success'/u);
  assert.match(steps[verify], /run: node scripts\/check-auth-internal-health\.mjs/u);
});
