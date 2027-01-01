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

1. Verify the exact VMMS SQL, role, both Hyperdrive IDs, Worker bindings,
   included capacity and disabled UI gate. Pin the reviewed UI Hyperdrive ID
   in ui-proof-stage.mjs. The candidate rejects execution while it is unset.
   Check the Auth staging Worker has no scoped configuration or schedules.
   Avoid concurrent staging deployments.
2. Review the exact SHA and CI. In protected auth-staging, dispatch the Auth
   staging gate with ui_proof_operation=bootstrap and confirm_ui_sha equal
   to that SHA. The script verifies the disabled gates and existing restricted
   worker, then registers the clients and transfers the bindings. It creates
   no identity or membership. For a previously retired pilot it reuses only
   the exact suspended realm and disabled, expired clients after checking
   their original associations and retirement audit. The prior client
   expiry must be at least one hour old to allow issued tokens to expire.
   It rotates the scoped secrets before enabling the clients.
3. Obtain fresh owner approval for the exact temporary administrator grant
   and its removal. The database owner grants only the existing banned
   synthetic administrator and writes the paired
   `employee_pilot.synthetic_admin_granted` audit event in the same
   transaction. Verify the account has no sessions, factors or active
   memberships. The runner requires the bootstrap actor, a grant less than
   ten minutes old and the matching successful audit event before enabling
   the synthetic login. It never grants or removes administrator access.
   If the window is missed, remove and audit the grant before another attempt.
4. Dispatch `ui_proof_operation=deploy` at the same SHA. The deployment guard
   checks the registered clients, disabled VMMS gate and unused Auth staging
   configuration before deploying the generated staging config. This enables
   scoped delivery and the synthetic employee pilot for a bounded window.
   Open the separately reviewed VMMS synthetic-only gate. Never use the
   production environment.
5. Dispatch ui_proof_operation=proof at the same SHA with
   confirm_ui_memberships set to
   rg-vmms-ui-proof:rg-vmms-ui-proof-admin-20261231,rg-vmms-ui-proof-switch-20261231.
   The protected runner generates credentials in memory, seeds the two
   synthetic identities and reactivates the exact previously retired
   rg-employee-pilot-admin-20261231. The two UI identities receive explicitly
   approved synthetic Google provider records with fixed fake provider IDs.
   These records permit the normal invitation proof checks after password and
   fresh TOTP verification. They do not exercise Google sign-in. The runner
   removes the exact provider records during retirement and retains audit events.
   It waits up to three minutes for the
   separately approved database-owner grant to that identity. The runner
   cannot grant itself administration. The temporary grant is limited by
   the approved proof procedure and must be removed by the owner afterward.
6. The runner uses fresh MFA for explicit Auth realm grants and revocations.
   Separate browser contexts exercise the actual OIDC callback, synthetic
   invitation issuance, the guarded inbox and normal claim with fresh MFA.
   The runner checks wrong subject and replay denial. It also exercises Head
   appointment, both role switches, stale-session denial and preservation
   of the independent administrator session. The browser gate injects the
   staging header only on the exact Auth origin, without following redirects
   with the header. It does not record traces or credentials.
7. The runner revokes the memberships, waits for signed delivery and retires
   synthetic credentials and sessions. The database owner removes and audits
   the exact temporary admin grant. Verify the outbox is drained before
   disabling the VMMS gate. Dispatch `ui_proof_operation=disable` at the same
   SHA to restore the base Auth staging config and remove the scoped
   configuration, employee pilot flags, service binding and schedule.
8. Dispatch ui_proof_operation=retire at the same SHA after both gates are
   disabled. It rejects active memberships, pending outbox entries and a
   remaining temporary admin grant. It suspends the dedicated realm, disables
   the three clients and membership resource, and removes the four named UI
   Worker secret bindings. Retain audit records. VMMS retires its own bindings.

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
