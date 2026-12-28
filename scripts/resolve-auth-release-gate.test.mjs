import { test } from 'node:test';
import assert from 'node:assert/strict';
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
