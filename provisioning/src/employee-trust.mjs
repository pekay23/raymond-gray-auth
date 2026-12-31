import { jwtVerify } from 'jose';
import { hasFreshMfa } from '../../identity/beta-evaluation/mfa-assurance.mjs';

// Verification only. Token issuance must use the maintained provider's
// client-credentials flow after a separately reviewed client registration.
export function employeeServiceVerifier({ issuer, audience, clientId, jwks }) {
  return async authorization => {
    if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) throw Error('unauthorized');
    const token = authorization.slice(7);
    if (!token || token.length > 16384) throw Error('unauthorized');
    const { payload } = await jwtVerify(token, jwks, {
      issuer, audience, algorithms: ['EdDSA', 'RS256'], clockTolerance: 5,
      requiredClaims: ['sub', 'iat', 'exp', 'client_id', 'scope'],
    });
    if (payload.aud !== audience || payload.client_id !== clientId ||
        typeof payload.sub !== 'string' || !payload.sub ||
        !Number.isFinite(payload.iat) || !Number.isFinite(payload.exp) ||
        payload.exp <= payload.iat || payload.exp - payload.iat > 300 ||
        payload.iat > Date.now() / 1000 + 5 ||
        payload.scope !== 'employee.invitations') throw Error('unauthorized');
    return { subject: payload.sub };
  };
}

// The resolver must use the same public OIDC subject mapping as the issuer.
// This adapter never accepts identity claims from browser request data.
export function employeeVerifiedSession({ auth, issuer, resolveSubject, hasGoogleAccount }) {
  return async request => {
    const current = await auth.api.getSession({ headers: new Headers(request.headers) });
    if (!current?.user?.id || current.user.emailVerified !== true ||
        !hasFreshMfa(current.session, current.user) ||
        !await hasGoogleAccount(current.user.id)) return null;
    const subject = await resolveSubject(current);
    if (typeof subject !== 'string' || !subject) return null;
    return { issuer, subject, email: current.user.email, emailVerified: true };
  };
}
