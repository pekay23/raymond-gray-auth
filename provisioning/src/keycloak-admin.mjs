import { remainingInvitationSeconds } from './domain.mjs';

export class IdentityConflictError extends Error {
  constructor() { super('Identity requires manual review'); this.name = 'IdentityConflictError'; }
}

export class PermanentProviderError extends Error {
  constructor(message, code = 'provider-rejected') { super(message); this.name = 'PermanentProviderError'; this.code = code; }
}

export class KeycloakAdmin {
  constructor({ baseUrl, realm, clientId, clientSecret, provisionedGroupId, provisionedGroupPath, fetchImpl = fetch }) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.realm = realm;
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.provisionedGroupId = provisionedGroupId;
    this.provisionedGroupPath = provisionedGroupPath;
    this.fetch = fetchImpl;
    this.cachedToken = null;
  }

  async token() {
    if (this.cachedToken && this.cachedToken.expiresAt > Date.now() + 15_000) return this.cachedToken.value;
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: this.clientId, client_secret: this.clientSecret });
    const response = await this.fetch(`${this.baseUrl}/realms/${encodeURIComponent(this.realm)}/protocol/openid-connect/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      if (response.status >= 500) throw new Error('Keycloak token service is unavailable');
      throw new PermanentProviderError('Keycloak service authentication is misconfigured', 'service-auth-rejected');
    }
    const token = await response.json();
    if (typeof token.access_token !== 'string' || !Number.isFinite(token.expires_in)) throw new Error('Invalid Keycloak token response');
    this.cachedToken = { value: token.access_token, expiresAt: Date.now() + token.expires_in * 1000 };
    return token.access_token;
  }

  async request(path, options = {}) {
    const token = await this.token();
    const response = await this.fetch(`${this.baseUrl}/admin/realms/${encodeURIComponent(this.realm)}${path}`, {
      ...options,
      headers: { authorization: `Bearer ${token}`, ...(options.body ? { 'content-type': 'application/json' } : {}), ...options.headers },
      signal: options.signal ?? AbortSignal.timeout(10_000),
    });
    return response;
  }

  async findByUsername(username) {
    if (!this.provisionedGroupId) throw new PermanentProviderError('Provisioned identity group is not configured', 'identity-lookup-rejected');
    for (let first = 0; ; first += 100) {
      const query = new URLSearchParams({ first: String(first), max: '100' });
      const response = await this.request(`/groups/${encodeURIComponent(this.provisionedGroupId)}/members?${query}`);
      if (!response.ok) {
        if (response.status >= 500) throw new Error('Keycloak identity lookup is unavailable');
        throw new PermanentProviderError('Keycloak identity lookup was rejected', 'identity-lookup-rejected');
      }
      const users = await response.json();
      const match = users.find((user) => user.username === username);
      if (match) return match;
      if (users.length < 100) return null;
    }
  }

  async ensureIdentity(operation) {
    const username = `vmms-${operation.operationId}`;
    const prior = await this.findByUsername(username);
    if (prior) {
      if (prior.attributes?.provisioningOperationId?.includes(operation.operationId)) return { kind: 'ready', userId: prior.id };
      throw new IdentityConflictError();
    }

    const created = await this.request('/users', {
      method: 'POST',
      body: JSON.stringify({
        username,
        email: operation.recipientEmail,
        firstName: operation.displayName,
        enabled: true,
        emailVerified: false,
        requiredActions: ['VERIFY_EMAIL', 'UPDATE_PASSWORD'],
        groups: this.provisionedGroupPath ? [this.provisionedGroupPath] : undefined,
        attributes: { provisioningOperationId: [operation.operationId] },
      }),
    });
    if (created.status === 201) {
      const location = created.headers.get('location');
      const id = location?.split('/').filter(Boolean).at(-1);
      if (id) return { kind: 'ready', userId: id };
      const recovered = await this.findByUsername(username);
      if (recovered?.attributes?.provisioningOperationId?.includes(operation.operationId)) return { kind: 'ready', userId: recovered.id };
      throw new Error('Created identity could not be reconciled');
    }
    if (created.status === 409) {
      const recovered = await this.findByUsername(username);
      if (recovered?.attributes?.provisioningOperationId?.includes(operation.operationId)) return { kind: 'ready', userId: recovered.id };
      throw new IdentityConflictError();
    }
    if (created.status >= 500) throw new Error('Keycloak identity creation outcome is uncertain');
    throw new PermanentProviderError('Keycloak identity creation was rejected', 'identity-create-rejected');
  }

  async sendEnrollmentEmail(userId, expiresAt) {
    const lifespan = remainingInvitationSeconds(expiresAt);
    if (!lifespan) throw new Error('Invitation expired before delivery');
    const query = new URLSearchParams({ lifespan: String(lifespan) });
    const response = await this.request(`/users/${encodeURIComponent(userId)}/execute-actions-email?${query}`, {
      method: 'PUT', body: JSON.stringify(['VERIFY_EMAIL', 'UPDATE_PASSWORD']),
    });
    if (!response.ok) throw new Error('Keycloak enrollment email outcome is uncertain');
  }

  async isEnrolled(userId) {
    const userResponse = await this.request(`/users/${encodeURIComponent(userId)}`);
    if (!userResponse.ok) throw new Error('Keycloak enrollment status lookup failed');
    const user = await userResponse.json();
    if (!user.emailVerified || (user.requiredActions ?? []).some((action) => ['VERIFY_EMAIL', 'UPDATE_PASSWORD'].includes(action))) return false;
    const credentialsResponse = await this.request(`/users/${encodeURIComponent(userId)}/credentials`);
    if (!credentialsResponse.ok) throw new Error('Keycloak credential status lookup failed');
    const credentials = await credentialsResponse.json();
    return credentials.some((credential) => credential.type === 'password');
  }

  async removeFromProvisioningGroup(userId) {
    if (!this.provisionedGroupId) throw new Error('Provisioned identity group is not configured');
    const response = await this.request(`/users/${encodeURIComponent(userId)}/groups/${encodeURIComponent(this.provisionedGroupId)}`, { method: 'DELETE' });
    if (!response.ok && response.status !== 404) throw new Error('Keycloak provisioning group cleanup failed');
  }
}
