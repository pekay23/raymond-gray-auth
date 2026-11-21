import { createHmac } from 'node:crypto';

export async function verifySessionTotpStepUp({ auth, pool, request, origin, digestKey, storage = 'evaluation' }) {
  const deny = () => new Response(null, { status: 403 });
  if (!['evaluation', 'auth'].includes(storage)) return deny();
  const table = storage === 'auth' ? 'auth_step_up_attempts' : 'evaluation_step_up_attempts';
  if (request.method !== 'POST' || request.headers.get('origin') !== origin || request.headers.get('content-type') !== 'application/json') return deny();
  let body;
  try { body = await request.json(); } catch { return deny(); }
  if (!body || Object.keys(body).length !== 1 || typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)) return deny();
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.session?.token || !session.user?.twoFactorEnabled) return deny();
  const attempt = await pool.query(`INSERT INTO ${table} (user_id, window_start, attempts)
    VALUES ($1, clock_timestamp(), 1)
    ON CONFLICT (user_id) DO UPDATE SET
      window_start = CASE WHEN ${table}.window_start < clock_timestamp() - interval '15 minutes' THEN clock_timestamp() ELSE ${table}.window_start END,
      attempts = CASE WHEN ${table}.window_start < clock_timestamp() - interval '15 minutes' THEN 1 ELSE ${table}.attempts + 1 END
    WHERE ${table}.window_start < clock_timestamp() - interval '15 minutes' OR ${table}.attempts < 5
    RETURNING user_id`, [session.user.id]);
  if (!attempt.rowCount) return new Response(null, { status: 429 });
  try { await auth.api.verifyTOTP({ body: { code: body.code }, headers: request.headers }); } catch { return deny(); }
  const digest = createHmac('sha256', digestKey).update(session.user.id).update(':').update(body.code).digest('hex');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const used = await client.query(`UPDATE ${table} SET last_code_digest = $2 WHERE user_id = $1 AND last_code_digest IS DISTINCT FROM $2 RETURNING user_id`, [session.user.id, digest]);
    if (!used.rowCount) { await client.query('ROLLBACK'); return deny(); }
    const updated = await client.query(`UPDATE "session" SET "twoFactorVerified" = true, "twoFactorVerifiedAt" = clock_timestamp() WHERE token = $1 AND "userId" = $2 AND "expiresAt" > now() AND EXISTS (SELECT 1 FROM "user" u JOIN "twoFactor" f ON f."userId" = u.id WHERE u.id = $2 AND u."twoFactorEnabled" = true AND f.verified = true) RETURNING id`, [session.session.token, session.user.id]);
    if (!updated.rowCount) { await client.query('ROLLBACK'); return deny(); }
    await client.query('COMMIT');
    return new Response(null, { status: 204 });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

export const syntheticStepUp = options => verifySessionTotpStepUp(options);

export const syntheticStepUpSchema = `CREATE TABLE IF NOT EXISTS evaluation_step_up_attempts (
  user_id text PRIMARY KEY, window_start timestamptz NOT NULL, attempts integer NOT NULL, last_code_digest text
)`;
