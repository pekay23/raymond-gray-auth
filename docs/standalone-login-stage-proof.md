# Standalone login staging proof

The registered `auth-staging.yml` workflow verifies by default. Only a manual
`mode=standalone-proof` dispatch from `codex/standalone-login-stage-proof-v5` can enter the
`auth-standalone-proof` environment. The legacy deployment job retains its existing scope and requires
`mode=legacy-deploy` for manual dispatch. The runtime is exactly `174c314b3c827a40303583020f5b936309cfb018`.
No production release, external mail or public enrollment is involved.

## Before any hosted use

An owner must review the exact workflow SHA and configure the separate environment
with required reviewers and an exact allowed branch. Set
`STANDALONE_PROOF_REVIEW_POLICY` to `independent-review` for prevention of self-review,
or explicitly approve `sole-owner-pekay23` only when that account is the sole authorized
reviewer. The latter requires exactly that one user reviewer and self-review enabled.
Both policies require a real GitHub environment approval for the current run with
the exact comment `standalone-proof-<nonce>`. The workflow checks the approval
history using its Actions read permission. Confirm protections apply to the plan.
Keep all
three secrets below **environment-only**, with no same-named repository or
organization secrets available to the workflow. GitHub otherwise permits secret
fallback. If these controls cannot be established, do not dispatch a proof.

The environment requires these credentials, supplied through approved protected custody

- `STANDALONE_CF_WORKER_EDITOR_TOKEN` is a short-lived Cloudflare account-scoped
  Worker editor token. Verify it can read the exact staging script settings,
  routes, domains, schedules and versions and upload/deploy/rollback that script.
  Cloudflare account-level permissions may cover other Workers, so do not claim
  per-script token isolation. Do not use a production or generic repository token.
- `STANDALONE_FIXTURE_DATABASE_URL` is a short-lived direct TLS connection for
  `rg_standalone_proof_runtime` on the pinned direct endpoint of the dedicated, synthetic-only staging project and database. The prior shared evaluation endpoint is not accepted for this proof.
  An independent database owner verifies the project, branch and endpoint before
  issuing it. The runner checks the exact host, role, database, schema, TLS,
  finite role expiry and absence of elevated or grant-writing privileges.
  No Neon management API key is used. The role must have no memberships or
  ownership. Grant only schema usage, SELECT on the fixture tables used by
  `standalone-stage-fixture.mjs`, INSERT on account, DELETE on account/session/twoFactor,
  and the required column UPDATE privileges on user, oauthClient, oauthAccessToken
  and oauthRefreshToken. Do not grant write access to identity administration,
  audit, realm or membership tables. Restrict privileges to this isolated schema.
- `STANDALONE_WORKER_DATABASE_URL` is a short-lived direct connection for
  `rg_standalone_worker_v1` on the exact same dedicated staging endpoint and
  database. The upload guard requires `sslmode=require`; the Worker enforces
  `verify-full` with its isolated proof schema search path.

The workflow initializes a fresh masked one-run proof gate. It preserves the
existing normal staging database binding, schema and gate; the dedicated
proof endpoint is accepted only through the protected proof path. Never
retrieve or print a Worker secret.

Set the environment variables `STANDALONE_CF_ACCOUNT_ID`,
`STANDALONE_PROOF_WORKFLOW_SHA`, `STANDALONE_PROOF_ACTOR`, `STANDALONE_PROOF_AUDIT_ACTOR`,
`STANDALONE_PROOF_NONCE` and `STANDALONE_PROOF_EXPIRES` independently.
The account must match the pinned account. The actor and triggering actor must both
match the approved actor. Use a fresh 32–64 character lowercase hex nonce and
an ISO UTC expiry no more than 60 minutes away. These variables do not replace
native environment review. Confirm the policy is a branch policy, not a tag
policy, if the GitHub API omits its type. Confirm no concurrent staging deployment or pilot,
current baseline version, exact bindings, no routes/domains/schedules and previews
disabled, and account capacity before approval.

The independent database owner runs the separately reviewed private grant transaction
on the verified isolated owner connector only after the workflow reaches its
pregrant wait. The grant must be under ten minutes old. The runner cannot grant
administration or write membership. The fixed fixture is single-use while its
audit records remain. A collision requires owner review, never deletion of audit.

## Execution and recovery

Dispatch once with `mode=standalone-proof`, the exact runtime SHA and approved nonce.
Verification-only runs do not access protected credentials or modify staging.
The proof checks password-only login without MFA enrollment, privileged denial,
signed OIDC/PKCE, essential ACR step-up and normal TOTP enrollment, subsequent
MFA login, admin navigation, unsafe return handling, anonymous denial and logout.
Ordinary ACR values are not elevated. Clients requiring MFA must request essential
`id_token.acr` and verify assurance and age. Email-code onboarding is separate.

The job has a 30-minute timeout and requires 35 minutes of approval remaining
before activation. It records the prior staging version, uploads without traffic,
checks bindings, then activates only that version. The final step restores the
previous version only if the active version is the uploaded version or already
the previous version. Unexpected drift stops automatic rollback. A forcibly
terminated runner may not execute final steps. Independently inspect and restore
the exact prior version if necessary, then verify bindings and triggers.

Runtime cleanup bans the synthetic user, removes credentials, factors and sessions,
revokes tokens and disables the client. The independent owner must always run
the separately reviewed private revocation transaction, including on cancellation or failure, and verify no active grant,
membership, credential or session remains. Preserve audit and the banned identity.
Revoke the temporary editor token and database role, terminate any remaining
connections for that exact role, remove the environment secrets and opt-in
variables, and verify their absence. Existing staging gate and production
configuration remain unchanged. Stop for owner review on any guard failure.
