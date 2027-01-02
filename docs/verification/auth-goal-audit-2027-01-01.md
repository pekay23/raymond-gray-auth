# Auth acceptance audit

## Release boundaries

The reviewed production main is `34686e09eb60adfda58653703e4f049d619880cb`.
The [production run](https://github.com/pekay23/raymond-gray-auth/actions/runs/52928643736)
deployed and verified the Worker. The active Worker version was
`41514f8c-a272-418c-aa08-af8bc1f2f266` at this readback. Public anonymous
session and discovery returned 200, root redirected to sign-in, and the
sign-in, account and admin shells returned 200. Shell responses do not prove
authenticated access or authorization. The [protected monitor](https://github.com/pekay23/raymond-gray-auth/actions/runs/53132470088)
passed. No production changes were made for this audit.

The invitation and scoped-revocation candidate
`6ab550abc0b2ac7e45f9ce4b23b7a50448fd19c0` is separate from main. Its
[CI gate](https://github.com/pekay23/raymond-gray-auth/actions/runs/53132926480)
passed, but the [hosted UI proof](https://github.com/pekay23/raymond-gray-auth/actions/runs/53133534926)
failed after synthetic seeding. It does not establish a successful full UI
journey. The [disable](https://github.com/pekay23/raymond-gray-auth/actions/runs/53134120931)
and [retirement](https://github.com/pekay23/raymond-gray-auth/actions/runs/53134329280)
passed. Auth staging had no scoped service binding, flags or cron afterward.
The restricted staging audit showed one earlier successful grant and one
revocation on December 31, zero current temporary-admin rows, and no new
grant event for the January 1 attempt. The VMMS owner reported the
[VMMS retirement](https://github.com/pekay23/raymond-gray-vmms/actions/runs/53134525441)
passed and the temporary Worker, Hyperdrive, role and owner secret were absent.
Audit history remains.

## Acceptance against the redesign and provisioning plans

| Goal | Evidence and remaining work |
| --- | --- |
| Sign-in and handoff | Main has trusted client context, method selection, safe automatic/manual continuation and denial paths. Synthetic OIDC browser tests cover continuation, replay and missing realm access. Real product behavior still requires each product's acceptance. |
| Password reset and lost factors | Main has generic reset responses, single-use token and session-revocation tests, recovery-code replacement and two-person lost-factor review. One earlier approved provider delivery was confirmed. It does not prove every inbox or real lost-factor recovery. |
| QR, TOTP and passkeys | Main provides QR/manual setup, confirmation and recovery codes. Synthetic tests exercise TOTP, virtual WebAuthn registration/sign-in/removal and session assurance. Physical device and actual provider behavior remain device-dependent. |
| Responsive portal | Main has account overview, methods, verification, profile and admin navigation, searchable/sortable/paginated administration and client editing. Browser tests cover narrow and desktop layouts. A full authenticated hosted VMMS staff UI journey is outstanding. |
| Branding and feedback | Main includes RG mark, favicon, shared shell, responsive styles, focus and loading states. Synthetic browser checks cover shell/navigation. Review actual device accessibility and product-specific signed-out screens with the product owner. |
| Local and cloud migration | Better Auth on Cloudflare and dedicated Neon is the active boundary. Historical Keycloak/compose and retired Vercel paths are not deployment paths. Synthetic restore and release checks do not establish production recovery time. |
| Invitation-only onboarding | Main preserves closed registration and explicit identity linking. The separate candidate implements the scoped, idempotent invitation ledger, expiry/resend policy and verified issuer/subject claim. Synthetic lifecycle tests pass; hosted new-account activation is not established by prelinked UI fixtures. |
| Application permissions | Auth controls realm admission and scoped revocation. Each application owns its site, roles, appointments and business permissions. Candidate Auth/VMMS tests cover scoped events, version checks, replay and denial. No Head, Operator, finance or safety grant is implied by an Auth invitation. |
| Hosted staff pilot | VMMS reported main `e79240c369054a23d562e5861691ba72bd95826a` and isolated bridge `435ca4255947366640f94cc7369a581d17bbee13`. Its local PostgreSQL, Workerd and browser proof passed. Hosted invitation claim, Head appointment, role switching, downgrade and separate admin-session preservation remain unproven after the Auth timeout. |

## Repeatable next proof

Review the candidate change before transferring it to the protected staging
branch. The runner now requires a recent owner-created grant with matching
audit evidence while the exact synthetic administrator is still banned.
It never creates or removes the grant. Missing, stale or unaudited grants
fail before enabling the identity. Local synthetic tests cover this guard.
The protected workflow remains pinned to its reviewed branch and SHA.

1. Confirm the precise Auth and VMMS revisions, green checks, isolated
   resources, capacity, disabled gates and rollback owners. Obtain fresh
   approval for the exact temporary grant and bounded staging window.
2. The database owner grants and audits only the banned synthetic admin
   before activation. Verify no sessions, factors or active memberships.
   If the ten-minute pregrant window is missed, remove and audit the grant.
3. Bootstrap and deploy only the reviewed scoped staging configuration,
   open the VMMS synthetic gate, and run the exact browser proof. Verify
   fresh MFA, verified subject binding, invitation claim/replay denial,
   independent Head appointment, role changes, scoped revocation and
   preservation of the independent admin session. Fake Google links do
   not prove real Google sign-in or email delivery.
4. On success or failure, close the VMMS gate, restore Auth staging,
   revoke and audit the temporary grant, drain scoped delivery, and run
   guarded retirement. Verify bindings, cron, routes, roles, fixtures and
   temporary owner secret are retired. Preserve audit records.
5. Review the exact result and production migration, client, delivery and
   rollback plan separately. No production promotion, real invitation or
   new paid resource is authorized by this audit.
