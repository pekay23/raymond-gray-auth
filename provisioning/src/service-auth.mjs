import { createRemoteJWKSet, jwtVerify } from 'jose';

export class ServiceTokenVerifier {
  constructor({ issuer, audience, callerClientId, requiredRole, jwks = null }) {
    this.issuer = issuer.replace(/\/$/, '');
    this.audience = audience;
    this.callerClientId = callerClientId;
    this.requiredRole = requiredRole;
    this.jwks = jwks ?? createRemoteJWKSet(new URL(`${this.issuer}/protocol/openid-connect/certs`));
  }

  async verify(authorization) {
    if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) throw new Error('unauthorized');
    const token = authorization.slice(7);
    if (!token || token.length > 16_384) throw new Error('unauthorized');
    const { payload } = await jwtVerify(token, this.jwks, {
      issuer: this.issuer,
      audience: this.audience,
      algorithms: ['RS256'],
      clockTolerance: 5,
    });
    const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!Number.isFinite(payload.iat) || !Number.isFinite(payload.exp) || payload.exp <= payload.iat || payload.exp - payload.iat > 300) {
      throw new Error('unauthorized');
    }
    if (!audiences.includes(this.audience)) throw new Error('unauthorized');
    const clientRoles = payload.resource_access?.[this.callerClientId]?.roles;
    if (payload.azp !== this.callerClientId || !Array.isArray(clientRoles) || !clientRoles.includes(this.requiredRole)) {
      throw new Error('unauthorized');
    }
    if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('unauthorized');
    return { subject: payload.sub };
  }
}
