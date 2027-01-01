export const pilotOrigin = 'https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
export const pilotAudience = `${pilotOrigin}/internal/v1/vmms/invitations`;
export function employeePilotEnabled(env, origin) {
  if (!env.AUTH_EMPLOYEE_PILOT_ENABLED) return false;
  if (env.AUTH_EMPLOYEE_PILOT_UNTIL !== undefined) {
    const until = Number(env.AUTH_EMPLOYEE_PILOT_UNTIL);
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isSafeInteger(until) || until > now + 1800) throw Error('pilot expiry rejected');
    if (until <= now) return false;
  }
  if (env.RG_AUTH_MODE !== 'preview' || origin !== pilotOrigin || env.AUTH_EMPLOYEE_PILOT_ENABLED !== 'true' ||
      ![env.AUTH_EMPLOYEE_PILOT_CLIENT_ID, env.AUTH_EMPLOYEE_PILOT_OIDC_CLIENT_ID]
        .every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(id)) ||
      env.AUTH_EMPLOYEE_PILOT_CLIENT_ID === env.AUTH_EMPLOYEE_PILOT_OIDC_CLIENT_ID) throw Error('pilot configuration rejected');
  return true;
}
export function employeePilotProviderOptions(origin, enabled) {
  if (!enabled) return {};
  if (origin !== pilotOrigin) throw Error('pilot origin rejected');
  return { resources: [{ identifier: pilotAudience, allowedScopes: ['employee.invitations'], accessTokenTtl: 300 }] };
}
