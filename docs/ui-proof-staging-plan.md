# Isolated VMMS UI proof

This is a local review candidate. Checking it out or testing it does not
deploy, register clients, create identities, grant access or send email.

## Scope

- Auth is limited to raymond-gray-auth-staging and the
  cloudflare_migration_fixture schema in identity_preview_runtime.
- VMMS owns raymond-gray-vmms-ui-proof-stage at
  https://raymond-gray-vmms-ui-proof-stage.workers.dev, its isolated database,
  restricted role, Hyperdrive, independent role placement and UI gate.
- Register rg-vmms-ui-proof-oidc-v1 for confidential authorization code,
  openid, PKCE S256 and client_secret_basic. Use only the exact UI origin
  /api/v1/auth/oidc/callback, /api/v1/auth/oidc/logout/callback and
  /api/v1/auth/oidc/backchannel-logout. Register
  rg-vmms-ui-proof-membership-read-v1 for client_credentials,
  client_secret_post and realm.membership.read with the existing exact
  membership-check audience. Both expire after 30 minutes. The dedicated
  rg-vmms-ui-proof realm starts without memberships.
- Rotate only the existing rg-vmms-employee-pilot-v1 client for a maximum
  20-minute synthetic invitation processor window. Its existing resource
  remains unchanged. Pin EMPLOYEE_WORKER_DB to the existing restricted
  Hyperdrive. The VMMS processor must independently enforce its site,
  recipient and time allowlists.
- Transfer generated secrets directly from protected CI memory to the named
  UI Worker bindings. Keep SESSION_SECRET under VMMS custody. No values are
  returned, logged or committed.

## Review and execution

1. Review the exact Auth and VMMS revisions and their green CI. Verify the
   isolated database, restricted role, both Hyperdrives, disabled UI gate,
   protected custody, included capacity and rollback owners. Avoid concurrent
   Auth staging deployments. The VMMS owner provisions the disabled bridge
   first and supplies the new UI Hyperdrive ID through the approved handoff.
2. Supply the same reviewed ID as `confirm_ui_hyperdrive_id` and the exact SHA
   as `confirm_ui_sha` on **every** protected Auth dispatch. The guard checks
   the ID against the Worker binding and Cloudflare metadata, including the
   isolated database, restricted user, host and disabled caching. Do not
   substitute the existing employee Hyperdrive. The current reviewed UI ID
   is `7766aea54efb485d81227aad737b7c6f`. Any replacement requires a new
   code review and exact CI verification.
3. Dispatch `ui_proof_operation=preflight` with the exact SHA and new ID.
   This is a read-only protected check of the Worker metadata, disabled
   gates, database scope, retired registration and absence of an existing
   administrator grant, sessions, factors and active memberships. It does not
   transfer secrets or start the window. Stop on any mismatch.
4. Once both sides are ready, obtain fresh owner approval for the exact
   temporary administrator grant and removal. The database owner grants only
   the existing banned synthetic administrator and writes the paired
   `employee_pilot.synthetic_admin_granted` audit event in the same transaction.
   Verify no sessions, factors or active memberships. Bootstrap and deploy
   reject a missing, stale or unaudited grant. The grant must be under ten
   minutes old when the runner seeds. The runtime never grants or removes
   administrator access.
5. Dispatch `ui_proof_operation=bootstrap`. It verifies the disabled gates,
   pregrant and restricted bindings before registering clients and transferring
   secrets. It creates no identity or membership. Retired records may be
   reused only when their exact associations and retirement audit match, the
   clients are disabled, their expiry is at least one hour old, and no active
   memberships or pending delivery remain. Secrets are rotated before use.
6. Dispatch `ui_proof_operation=deploy`. The guard rechecks the pregrant,
   registered clients and disabled VMMS gate before enabling the bounded
   Auth configuration and retry schedule. Then open the separately reviewed
   VMMS synthetic-only gate. Never use the production environment.
7. Dispatch `ui_proof_operation=proof` with
   `confirm_ui_memberships=rg-vmms-ui-proof:rg-vmms-ui-proof-admin-20261231,rg-vmms-ui-proof-switch-20261231`.
   The runner checks the pregrant again before enabling the synthetic login.
   It generates credentials in memory and uses approved fake Google links.
   Password and fresh TOTP are exercised, not real Google sign-in. Separate
   browser contexts cover the OIDC callback, invitation claim, wrong-subject
   and replay denial, Head appointment, role switches, stale-session denial
   and preservation of the independent administrator session.
8. The runner revokes memberships, waits for signed delivery and retires
   synthetic credentials and sessions. On success or failure, close the VMMS
   gate and dispatch `ui_proof_operation=disable` to restore the base Auth
   configuration and remove the service binding, flags and schedule. The
   database owner removes and audits the exact temporary admin grant.
9. With both gates closed and the grant removed, dispatch
   `ui_proof_operation=retire`. It rejects active memberships, pending outbox
   entries and remaining admin grants, suspends the realm, disables the
   clients and removes the four named VMMS secret bindings. Keep the UI
   Hyperdrive until Auth retirement succeeds. VMMS then retires its Worker,
   Hyperdrive, role and owner secret. Verify all cleanup and retain audit.
   If a preflight or window fails, stop, revoke and audit the grant, and
   reconcile any partial bootstrap before retiring the VMMS bridge. A new
   attempt requires fresh approval.

The browser runner uses the guarded VMMS inbox for the exact synthetic request.
It claims through Auth with the target's fresh MFA session and checks replay
denial. If claiming fails before enrollment, it attempts guarded cancellation.
VMMS retires the exact nonactive request using its fixture cleanup and retains
the enrollment audit. The prelinked VMMS identities cannot prove new-account
activation without a separately authorized Operator and unlinked target.
No real mail or provider access is included.

If bootstrap partially fails, keep both gates disabled, inspect exact
registration and binding metadata in protected custody and use the guarded
retirement operation after reconciliation. Do not rerun bootstrap over a
collision. Escalate unexpected state for review. No production changes are
included.

## Separate Hyperdrive metadata credential

The existing Auth staging upload token received HTTP 403 on the Hyperdrive
GET endpoint in run 53162132088. Do not change that token. The Cloudflare
[Get Hyperdrive API](https://developers.cloudflare.com/api/hyperdrive/methods/get/)
accepts Hyperdrive Read or Write. Request only Hyperdrive Read.

For a separately approved diagnostic, an account owner can create a
short-lived token restricted to the Raymond Gray Cloudflare account
`b92155512e8604bae644ef0e55f94749`. Set an expiry no more than 60 minutes
after creation. Select only Hyperdrive Read, with no Write, Worker, zone,
database or other permissions. Use an individual configuration restriction
if the dashboard offers one. The documented endpoint is account-scoped, and
the code restricts requests to the exact reviewed configuration ID.

Save the value directly as the `CLOUDFLARE_HYPERDRIVE_READ_TOKEN`
**auth-staging environment secret** in the Auth repository. Never place it
in a dispatch input, log, local file or chat. The existing
`CLOUDFLARE_API_TOKEN` remains unchanged. The metadata step receives only
the read token and performs an exact GET. Later steps receive a five-minute
attestation bound to the configuration, commit and workflow run. They retain
their existing credentials and never receive the read token.

The owner should verify the token policy lists Hyperdrive Read only and the
single account before saving it. This policy review establishes the absence
of write permission without sending a write request. The code tests that
the diagnostic makes only a GET and never falls back to the upload token.
No credential has been created by this change.

After the separately approved diagnostic, delete the environment secret and
revoke the token immediately. A future pilot needs separate approval and
enough token lifetime for its entire bounded cleanup. If the token is
revoked or expires before cleanup, stop activation and have the staging
owner reconcile the exact resources under the rollback plan.
