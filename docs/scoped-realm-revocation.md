# Scoped realm revocation

This is an opt-in, preview-only implementation. No deployment, migration,
client registration, credential or cron is enabled by this change. Production
rejects `AUTH_SCOPED_REALM_REVOCATION`. Migration 008 refuses production.

## Contract

The configured realm must have exactly one public-subject OIDC client with the
exact registered HTTPS backchannel URI and session-required disabled. The
configuration contains `realmId`, `clientId`, `serviceClientId`, and
`backchannelUri`. Only trusted deployment configuration may select these
values. Administrators cannot link another client to the configured realm.

A fresh-MFA administrator's membership revoke suspends the membership, revokes
that realm's client tokens, and inserts a durable outbox record in the same
transaction. The shared Auth session remains untouched. Membership transitions
increment a database-maintained version. The last revocation time is retained
on regrant. Regrant never restores old sessions.

The outbox sends standard OIDC backchannel logout tokens using Better Auth's
JWT signing helper. The token has `typ=logout+jwt`, issuer, audience, public
subject, stable event UUID as `jti`, `iat`, a 120-second expiry, and the
standard backchannel logout event. Additional signed claims are
`rg_realm_id`, `rg_membership_version` (integer), `rg_revoked_at` (original
Unix seconds), and `rg_membership_status=suspended`. No `sid` is sent because
the operation invalidates every session for this subject at this client.
Retries retain the event ID and original cutoff and sign a fresh token.
A regrant supersedes pending events. A receiver must apply versions
monotonically and use the original cutoff even for an in-flight older event.

The preview Worker delivers exclusively through the
`VMMS_SCOPED_LOGOUT_RECEIVER` service binding. A missing binding fails closed;
there is no public-network fallback. The request URL must equal the registered
backchannel URI. The private receiver must accept only the exact POST path.

The receiver returns 200 or 204 only after durable local invalidation. Failed
delivery is retried with a leased outbox and capped exponential delay. Each
attempt is audited without token contents. The Worker can drain on a membership
change and on a scheduled event. A separately reviewed cron trigger is needed
for unattended retries. Monitor pending age and repeated failures.

## Authoritative membership check

`POST /internal/v1/realm-memberships/check` accepts a JSON body containing
only `subject`. It requires a short-lived OAuth client-credentials JWT with
`typ=at+jwt`, issuer equal to Auth, audience equal to the full endpoint URL,
`sub` and `client_id` equal to the configured service client, and scope exactly
`realm.membership.read`. Browser cookies are rejected. The service client must
be enabled and registered exclusively for this grant and scope. Its resource
registration must issue JWTs with a maximum 300-second lifetime.

The response contains `issuer`, `client_id`, `realm_id`, `subject`, `status`
(active, suspended, or absent), `version` (zero if absent), and `revoked_at`
(Unix seconds or null). The RP binds the active version during fresh OIDC
login, rejects authentication at or before the cutoff, and checks the same
version on protected requests with a maximum five-second cache. Missing,
stale, unavailable, or mismatched results deny access. Existing sessions
without a version must sign in again. Other applications' sessions are untouched.

## Staging gate

Before enabling, obtain review of the exact isolated preview database/schema,
migration 008 and runtime grants, public client and backchannel URL, dedicated
service client/resource registration and secret custody, and bounded cron.
Apply the migration only to the approved isolated preview schema. Register
the exact HTTPS receiver through existing protected client controls, configure
the preview Worker, and verify actual signed delivery, retry after failure,
replay, regrant during delivery, missed event, outage and other-client session
preservation. Check the RP's issuer, audience, algorithm, signature, event,
cutoff and version validation. Keep production disabled until a separate
reviewed rollout, production migration and recovery plan are approved.

To roll back staging, disable the configuration and cron, stop RP access
until its authoritative gate is safe, retain audit/outbox records, and revoke
the dedicated service client. Do not delete shared identities or sessions.
