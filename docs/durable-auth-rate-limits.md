# Durable authentication rate limits

Cloudflare Workers do not share in-memory counters. The Cloudflare Auth
configuration uses Better Auth's custom storage interface backed by an atomic
PostgreSQL upsert. It stores HMAC digests of Better Auth's IP/path keys using the
existing Auth digest key. Raw IP addresses and paths are not stored in this
table. Expired buckets are removed in bounded batches on subsequent requests.

Better Auth's default and plugin short-window rules remain active. Password
sign-in additionally allows 30 requests per 15 minutes per IP. Password-reset
requests additionally allow 5 per 15 minutes per IP. The Worker trusts the Cloudflare connecting-IP
header at ingress. Shared networks can share a bucket. A database failure
fails the request closed.

## Migration and rollout

Identity and database owners must review migration 007, the exact candidate
commit, runtime grants, rollback version, privacy and load impact before any
hosted change. This plan does not authorize applying the migration.

1. Verify backups and record the previous compatible Worker version. Apply
   `007_durable_auth_rate_limit.sql` first to the isolated Auth staging schema
   with its restricted runtime role. The migration checks database and schema,
   requires version 6 and uses a five-second lock timeout.
2. Verify version 7 and the runtime's SELECT, INSERT, UPDATE and DELETE grants
   on the new table. Deploy the exact candidate to protected staging. Verify
   readiness, sign-in, MFA, recovery, OIDC and sign-out with synthetic clients.
   Check cross-instance throttling, expiry, and failure behavior.
3. After separate owner approval, apply the same SQL to the dedicated Auth
   production database. Verify only schema and grant metadata. Set the
   protected schema attestation to 7 and enable the release gate for the
   reviewed, staged commit.
4. Verify production health and the watchdog, then close the release gate.
   Do not change credentials, DNS or user records.

If verification fails, restore the recorded compatible Worker through the
protected rollback process. Retain the additive table and migration record.
The previous Worker ignores the new table. Review rate-limit errors and
shared-network impact before retrying.
