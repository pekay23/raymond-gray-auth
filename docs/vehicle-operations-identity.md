# Vehicle operations identity handoff

## Contract for the VMMS integration owner

The OIDC contract is unchanged. Use the configured exact issuer and client audience, Authorization Code + PKCE S256, state and nonce. Validate the signed ID token through the maintained OIDC client. Map the exact validated (iss, sub) to one VMMS person. Preserve existing mappings and local customer/staff records. Never derive identity from email or merge records by email.

Request openid profile email only. Email and name are display/contact data. Where required, validate acr = urn:raymond-gray:auth:mfa and amr containing mfa from the authenticated ID token, under the provider's fresh-MFA policy. Missing assurance cannot satisfy a sensitive action. The provider's freshness window is ten minutes; an existing VMMS session does not prove fresh MFA. Do not treat a client-supplied value as assurance. No organisation, qualification, capacity or work permission is asserted.

One VMMS person can have multiple separately approved affiliations and engagements. On sign-in establish one opaque VMMS session. On capacity selection and every protected action VMMS must resolve the person and requested capacity against current records. Enforce organisation, case, work order, assignment, qualification, time and action constraints server-side, including downloads and exports. Deny missing, expired, suspended or unavailable decisions. A capacity selector is not a grant. Switching capacity must recheck authorization and record actor, capacity and resource in the audit trail.

## Account lifecycle

- Named partner managers and facility technicians each receive their own central identity and explicit VMMS realm access. Managers cannot create shared logins or authenticate on behalf of technicians. VMMS separately approves facility membership and manager scope.
- Independently approved technicians use the same invitation and authentication process. VMMS records independent engagement approval and checks eligibility per assignment.
- Engineering reviewers and insurer users receive named identities. VMMS separately records reviewer authority and insurer organisation and referral scope. Neither a reviewer label nor an insurer label grants access.
- Existing employees and customers retain their identities and mappings. Grant an existing user VMMS realm membership by immutable user ID after verifying the person through an approved administrative process. Add capacity records to the existing VMMS person. Do not invite a second identity for a new capacity.
- For a new person, an identity administrator with fresh MFA creates a time-limited invitation for the intended realm. The recipient signs in through Google with the invited verified email. Public signup and implicit same-email linking are disabled. Invitation acceptance establishes realm access only. Confirm the resulting subject with the VMMS owner before provisioning local mappings. Delivery requires configured mail; do not send invitations during development.
- For another login method, authenticate to the existing account, complete fresh MFA and explicitly link through Better Auth. Verify ownership of the new provider account. A matching email alone cannot link. Enroll a user-verified passkey and TOTP/recovery codes where supported. Store recovery codes offline. Never share factors.
- For lost factors, use a remaining enrolled factor or recovery code. If none remain, require independently verified identity and reviewed administrator-assisted recovery. Revoke affected sessions and compromised authenticators, re-enroll and audit. No email-only bypass. A fully automated lost-all-factors recovery flow is not established.
- For a VMMS departure, suspend local access immediately and revoke VMMS sessions and grants. Revoke the central VMMS realm membership when all VMMS access ends; preserve other realm access. The control plane revokes stored OAuth tokens and requests central session revocation, reporting failures. Offline JWTs and existing RP sessions may survive until expiry unless the RP enforces revocation. VMMS must invalidate its own sessions and recheck active status on requests.
- For compromise or global deactivation, suspend access in every product, revoke provider sessions and tokens, and confirm denial in each RP. The Auth control plane supports central suspension, session and token revocation, and dual-review factor recovery. Verify suspension and local denial in every product separately. Realm suspension or session deletion alone does not disable the central identity.

## VMMS ownership and acceptance

VMMS owns person-to-affiliation mappings, employment and independent engagement records, qualification evidence, insurer relationships, action decisions and all financial approvals. Keep private records scoped to the relevant organisation. Test a person with employee, facility and independent engagements using one subject. Only return currently eligible capacities. Expire a qualification or revoke a facility assignment during a session and deny the next affected action without removing unrelated valid capacities. Test cross-insurer and cross-facility case, attachment and export denial. Verify provider logout/back-channel delivery and local revocation separately. Preserve audit records.

This handoff is for the VMMS integration owner. December 2026 browser verification reached the VMMS workspace and returned to its signed-out page after central logout. Cross-organisation and cross-realm denial remain separate acceptance checks.

## Local verification

Run from identity/beta-evaluation with `node --test control-plane.test.mjs account.test.mjs auth.test.mjs mfa-assurance.test.mjs postgres.test.mjs`.

The isolated tests cover explicit linking gates and implicit-link denial, one central user with two realm memberships, revocation without removing the other membership, token revocation, suspended realm denial, signed OIDC subject continuity and expired provider-session denial. The control-plane test uses a stub for session revocation delivery. The PostgreSQL protocol test uses an in-memory database and a loopback socket. These tests do not establish live provider logout delivery or global account disablement.

The VMMS capacity-selection, local session expiry, qualification expiry and cross-organisation resource tests require the VMMS implementation and remain acceptance work for its owner. No VMMS business permission logic is implemented in this repository. The integration contract is unchanged, so the handoff requires no new token fields.
