// Local Workerd fixture only. Never import this module in a deployed Worker.
import { createHash } from 'node:crypto';
import { createCloudflareWorker } from '../../identity/beta-evaluation/cloudflare-worker.mjs';
import { createEmployeeWorkerHandler } from '../src/employee-worker.mjs';
import { createSyntheticDelivery } from '../src/employee-synthetic-delivery.mjs';
import { pilotOrigin } from '../src/employee-worker-pilot.mjs';

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/health') return new Response('ready');
    const records = new Map(), messages = [];
    const id = '00000000-0000-4000-8000-000000000001';
    const row = { operation_id: id, state: 'queued', email: 'head@example.test', claim_digest: createHash('sha256').update('a'.repeat(43)).digest('hex') };
    const db = { async query(sql, values) {
      if (sql.startsWith('INSERT INTO employee_synthetic_delivery')) {
        const [delivery_id, operation_id, ciphertext, iv, state] = values;
        records.set(delivery_id, { delivery_id, operation_id, ciphertext, iv, state });
      } else if (sql.startsWith('SELECT * FROM employee_synthetic_delivery')) {
        return { rows: [...records.values()].filter(item => item.operation_id === values[0] &&
          item.state === (sql.includes('\'queued\'') ? 'queued' : 'delivered')) };
      } else if (sql.startsWith('UPDATE employee_synthetic_delivery')) {
        records.get(values[0]).state = sql.includes('\'void\'') ? 'void' : 'delivered';
      } else if (sql.startsWith('UPDATE employee_invitation')) row.state = 'invitation_sent';
      return { rows: [] };
    } };
    const invitations = {
      transaction: fn => fn(db), locked: async () => row, expire: async (_db, value) => value,
      audit: async (_db, _id, action) => { messages.push(action); },
      async create(input) {
        if (input.operationId !== id) throw Error();
        await delivery.enqueue(db, { operationId: id, token: 'a'.repeat(43), email: row.email });
      },
      status: async () => ({ operationId: id, state: row.state }),
    };
    // All state is deliberately scoped to this single synthetic request.
    const delivery = await createSyntheticDelivery({
      keyMaterial: 'synthetic-workerd-key-0123456789012345678901234567890123456789', invitations,
    });
    const worker = createCloudflareWorker({
      createService: () => ({ close: async () => {} }),
      createPilotPool: () => ({ close: async () => {} }),
      createPilot: async () => createEmployeeWorkerHandler({
        invitations, delivery, origin: pilotOrigin,
        verifyService: async auth => auth === 'Bearer synthetic' ? { subject: 'synthetic-worker' } : null,
        getVerifiedSession: async () => null, assets: {},
      }),
    });
    const env = { RG_AUTH_MODE: 'preview', AUTH_CLOUDFLARE_PREVIEW_ORIGIN: pilotOrigin,
      AUTH_EMPLOYEE_PILOT_ENABLED: 'true', AUTH_EMPLOYEE_PILOT_CLIENT_ID: 'synthetic-service-client',
      AUTH_EMPLOYEE_PILOT_OIDC_CLIENT_ID: 'synthetic-staff-client',
      AUTH_EMPLOYEE_PILOT_UNTIL: String(Math.floor(Date.now() / 1000) + 1200),
      STAGING_ACCESS_TOKEN: 'synthetic-gate' };
    const headers = { 'x-rg-staging-token': 'synthetic-gate', authorization: 'Bearer synthetic',
      'idempotency-key': id, 'content-type': 'application/json' };
    const path = '/internal/v1/vmms/invitations';
    // Exercise WebCrypto encryption/decryption and the actual Worker router.
    const result = await worker.fetch(new Request(`${pilotOrigin}${path}`, { method: 'POST', headers,
      body: JSON.stringify({ operationId: id, email: row.email, displayName: 'Synthetic' }) }), env);
    const inbox = await worker.fetch(new Request(`${pilotOrigin}${path}/${id}/synthetic-inbox`, { headers }), env);
    if (result.status !== 202 || inbox.status !== 200) throw Error('Synthetic worker route rejected');
    const payload = await inbox.json();
    const blocked = await worker.fetch(new Request(`${pilotOrigin}${path}`), env);
    return Response.json({ create: result.status, inbox: inbox.status, encrypted: !JSON.stringify([...records.values()]).includes(payload.token),
      delivered: messages.includes('synthetic_delivered'), blocked: blocked.status });
  },
};
