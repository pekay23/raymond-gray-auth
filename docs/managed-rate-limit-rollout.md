# Managed request throttling rollout

The outer handler previously shared an anonymous in-memory bucket across
unrelated requests and accepted cookie values as bucket identifiers. This
change delegates protocol endpoints to Better Auth's durable limits and
uses the existing migration 007 table for managed routes. Managed buckets
use a keyed digest of Cloudflare's ingress address. Missing ingress addresses
and database failures fail closed. Local evaluation retains its existing
fallback because it has no Cloudflare ingress.

## Review and staging

1. Review the exact commit and confirm schema 7 is already present in the
   isolated staging and production identity databases. No migration, grant,
   secret, DNS, email or account change is included.
2. Require CI, security scans, browser checks and the isolated regression.
   Deploy the exact reviewed main commit through the protected staging gate.
3. Verify managed capabilities and admin navigation from the staging browser,
   OIDC discovery and session, and per-address throttling using synthetic
   requests. Confirm the staging ingress supplies the Cloudflare address and
   that a missing address fails closed. Do not send real mail.

## Production and rollback

Record the current Worker version and require the existing production approval
and exact-commit staging gate before promotion. Verify readiness, discovery,
session and managed capabilities, then monitor errors and rate-limit events.
The limit is shared by clients behind the same public address. If the new
version fails verification, restore the recorded Worker version through the
protected release procedure. Keep schema 7 and existing audit records intact.
