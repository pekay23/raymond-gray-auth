import { test } from 'node:test';
import assert from 'node:assert/strict';
import { employeePilotEnabled, employeePilotProviderOptions, pilotOrigin, pilotAudience } from '../../provisioning/src/employee-pilot-policy.mjs';

test('employee provider configuration is opt-in, scoped and preview-only', () => {
  const preview = { RG_AUTH_MODE: 'preview' };
  const enabled = { ...preview, AUTH_EMPLOYEE_PILOT_ENABLED: 'true',
    AUTH_EMPLOYEE_PILOT_CLIENT_ID: 'synthetic-service-client', AUTH_EMPLOYEE_PILOT_OIDC_CLIENT_ID: 'synthetic-staff-client' };
  assert.equal(employeePilotEnabled(preview, pilotOrigin), false);
  assert.throws(() => employeePilotEnabled({ ...preview, AUTH_EMPLOYEE_PILOT_ENABLED: 'true' }, pilotOrigin));
  assert.throws(() => employeePilotEnabled({ ...enabled, RG_AUTH_MODE: 'production' }, pilotOrigin));
  assert.throws(() => employeePilotEnabled(enabled, 'https://other.example.test'));
  assert.equal(employeePilotEnabled(enabled, pilotOrigin), true);
  assert.deepEqual(employeePilotProviderOptions(pilotOrigin, false), {});
  assert.deepEqual(employeePilotProviderOptions(pilotOrigin, true).resources, [
    { identifier: pilotAudience, allowedScopes: ['employee.invitations'], accessTokenTtl: 300 },
  ]);
});
