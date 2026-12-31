import { createHash, randomUUID } from 'node:crypto';

// Staging only. No network delivery, and no plaintext tokens in the database.
export async function createSyntheticDelivery({ keyMaterial, invitations }) {
  if (typeof keyMaterial !== 'string' || keyMaterial.length < 48) throw Error('pilot key required');
  const enc = new TextEncoder();
  const material = await crypto.subtle.importKey('raw', enc.encode(keyMaterial), 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: enc.encode('rg-auth-employee-pilot-v1'),
    info: enc.encode('synthetic-delivery-only'),
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const aad = (operationId, deliveryId) => enc.encode(`${operationId}:${deliveryId}`);
  const hash = token => createHash('sha256').update(token).digest('hex');
  const decrypt = async row => JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({
    name: 'AES-GCM', iv: Buffer.from(row.iv, 'base64'), additionalData: aad(row.operation_id, row.delivery_id),
  }, key, Buffer.from(row.ciphertext, 'base64'))));
  return {
    async enqueue(db, { operationId, token, email }) {
      if (!email.endsWith('.test')) throw Error('synthetic recipient required');
      const id = randomUUID(), iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt({
        name: 'AES-GCM', iv, additionalData: aad(operationId, id),
      }, key, enc.encode(JSON.stringify({ token, email })));
      await db.query('INSERT INTO employee_synthetic_delivery(delivery_id,operation_id,ciphertext,iv,state) VALUES($1,$2,$3,$4,$5)',
        [id, operationId, Buffer.from(ciphertext).toString('base64'), Buffer.from(iv).toString('base64'), 'queued']);
    },
    async drain(id, actor) {
      return invitations.transaction(async db => {
        let invitation = await invitations.expire(db, await invitations.locked(db, id), actor);
        const { rows } = await db.query('SELECT * FROM employee_synthetic_delivery WHERE operation_id=$1 AND state=\'queued\' ORDER BY created_at,delivery_id FOR UPDATE', [id]);
        for (const row of rows) {
          const payload = await decrypt(row);
          if (invitation.state !== 'queued' || hash(payload.token) !== invitation.claim_digest || payload.email !== invitation.email) {
            await db.query('UPDATE employee_synthetic_delivery SET state=\'void\' WHERE delivery_id=$1', [row.delivery_id]);
            continue;
          }
          await db.query('UPDATE employee_synthetic_delivery SET state=\'delivered\',delivered_at=now() WHERE delivery_id=$1', [row.delivery_id]);
          await db.query('UPDATE employee_invitation SET state=\'invitation_sent\' WHERE operation_id=$1', [id]);
          await invitations.audit(db, id, 'synthetic_delivered', actor);
          invitation = { ...invitation, state: 'invitation_sent' };
        }
      });
    },
    async inbox(id) {
      return invitations.transaction(async db => {
        const invitation = await invitations.expire(db, await invitations.locked(db, id), 'synthetic-inbox');
        if (invitation.state !== 'invitation_sent') return null;
        const { rows } = await db.query('SELECT * FROM employee_synthetic_delivery WHERE operation_id=$1 AND state=\'delivered\' ORDER BY created_at DESC,delivery_id DESC', [id]);
        for (const row of rows) {
          const payload = await decrypt(row);
          if (hash(payload.token) === invitation.claim_digest) return payload;
        }
        return null;
      });
    },
  };
}
