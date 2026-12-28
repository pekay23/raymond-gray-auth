import { createHmac } from 'node:crypto';

// Better Auth supplies the normalized IP/path key. Store only a keyed digest.
// The database arbitrates concurrent requests across Worker instances.
export function createDurableRateLimitStorage(pool, digestKey) {
  if (typeof digestKey !== 'string' || digestKey.length < 48) throw new Error('A rate-limit digest key is required.');
  return {
    async consume(key, rule) {
      if (typeof key !== 'string' || !Number.isSafeInteger(rule?.window) || rule.window < 1 ||
          !Number.isSafeInteger(rule?.max) || rule.max < 1) throw new Error('Invalid rate-limit rule.');
      const digest = createHmac('sha256', digestKey).update('auth-rate-limit-v1:').update(key).digest('hex');
      // Bound cleanup work and remove expired buckets even if their clients never return.
      const result = await pool.query(`with expired as (
        delete from "managedAuthRateLimit" where "expiresAt" <= now() and key in (
          select key from "managedAuthRateLimit" where "expiresAt" <= now() and key <> $1
          order by "expiresAt" limit 100
        )
      ) insert into "managedAuthRateLimit" (key,count,"expiresAt")
        values ($1,1,now()+$2*interval '1 second')
        on conflict (key) do update set
          count=case when "managedAuthRateLimit"."expiresAt" <= now() then 1 else "managedAuthRateLimit".count+1 end,
          "expiresAt"=case when "managedAuthRateLimit"."expiresAt" <= now() then now()+$2*interval '1 second' else "managedAuthRateLimit"."expiresAt" end
        where "managedAuthRateLimit"."expiresAt" <= now() or "managedAuthRateLimit".count < $3
        returning count`, [digest, rule.window, rule.max]);
      return { allowed: result.rowCount === 1, retryAfter: result.rowCount === 1 ? null : rule.window };
    },
  };
}
