# Shared identity user provisioning plan

16 November 2026 replacement direction: follow the [managed-services redesign plan](managed-services-redesign-plan-2026-11-16.md) for future hosting and provider work. The owner excludes Railway and user-managed containers. Existing Keycloak behavior and tests below remain provider-specific evidence; no managed replacement or policy waiver is claimed.

**Status: staging implementation approved; production remains unapproved.** The owner approved a VMMS-only provisioning API, isolated staging verification, separate Operator and Head duties, one-time owner bootstrap/recovery, verified recipient addresses, and an organization-controlled invitation sender. Invitations must expire after 24 hours and may be resent once. This approval does not authorize production identities, invitation delivery, provider changes, or role grants. The owner supplied and confirmed an initial staff roster in chat for later production setup; names and addresses are deliberately not copied into this repository.

## Goal and boundaries

Allow Raymond Gray products to create individual central sign-in identities through a controlled process, then link each verified identity to only the product account and access approved for that person.

Shared auth owns central identities, login methods, email verification, enrollment, recovery, passkeys, and central session revocation. Each product owns its account, organization/site membership, roles, and permissions. A central account or invitation never grants a product role, site access, technical sign-off, financial approval, or customer-data access.

The first requested use is VMMS at one service centre. The same service must support future Raymond Gray products through separate product clients and narrowly scoped service identities. No product receives Keycloak administrator credentials. No email address is an identity key, and matching email alone must never auto-link accounts.

## Current evidence and gaps

- The production OIDC discovery endpoint and exact VMMS web callback have passed an unauthenticated preflight. A hostile redirect was rejected.
- No real production sign-in, token exchange, VMMS production callback session, central logout, Google login, email delivery, or passkey enrollment was verified.
- VMMS has a durable Operator request queue and a local fake-provider worker contract. It has no connected production shared-auth provisioning client.
- The auth repo now contains a local-only private provisioning API, isolated PostgreSQL ledger/outbox, Keycloak Admin adapter, and staging harness. It accepts only synthetic `.test` recipients, rejects non-local issuer/database endpoints, returns an issuer/subject only after enrollment is verified, and records uncertain delivery without automatic resend. The staging adapter no longer searches every realm user by recipient email; a Keycloak unique-email conflict routes to manual review.
- Component tests pass (14 passed and one PostgreSQL test skipped without a configured test URL), and the disposable PostgreSQL integration test passes using separate migration and runtime roles. Coverage includes token-claim denials, concurrent idempotency, duplicate-recipient review, resend/expiry, enrollment-state persistence, append-only audit, and runtime DDL denial. The earlier Keycloak rehearsal passed with broad `manage-users` access and does not meet the security boundary. The updated FGAP v2 fixture proves that unrelated user reads, password resets and client listing are denied without realm-management roles, and the service successfully delivered a synthetic invitation. The complete harness still needs a successful rerun after correcting a test query and extending the slow-start timeout. Recipient enrollment completion and VMMS callback/linking remain unverified; see the [staging verification record](verification/provisioning-staging-2026-11-15.md).
- The provisioning API is not yet integrated with the VMMS worker or deployed to any staging host. Production provisioning and invitation delivery remain disabled. Existing Keycloak fixture scripts remain test tools and must not be reused for production.
- The first VMMS Operator and first Head role placement require a separate, one-time reviewed bootstrap. The Head must not be silently made the VMMS Operator.
- The owner supplied a separate initial Operator identity and confirmed the initial Head, Service Advisor, two EV Team Leads, and EV technical staff for one site (EV Afriq After Sales Service Center, City Galleria). The Operator is account-administration only. The Service Advisor also has an EV technical placement; each Team Lead also has an Engineer placement. The remaining EV technical placements are supplied as engineer/technician roles, including one explicitly named technician. This is a roster summary only; exact identities remain in the owner's private record.
- No Supervisor was named. Technician reporting links and any Supervisor placements must stay unassigned until the owner names the supervisors. The two Team Leads do not receive technical sign-off or release authority from their role titles.

## Proposed production flow

1. **Prepare the environment.** Confirm the production issuer, exact VMMS client and callback, TLS, production service ownership, private network path, and secret-manager locations. Keep Google provider configuration, email delivery, and product provisioning credentials separate from repository files.
2. **Create central identities through shared auth.** Add a private, versioned, idempotent API callable only by the VMMS provisioning worker. Persist an operation before external work. A repeated operation ID and identical request returns the same outcome; changed data under the same ID conflicts. An existing central identity becomes a manual review outcome. Never link by email.
3. **Verify the person.** In staging, issue a one-time invitation that expires 24 hours after creation and permits at most one resend. Use a synthetic recipient and a non-delivery or test-mail adapter until the sender and message are separately approved for production. Require verified enrollment before issuing a stable OIDC subject to the product. Do not place invitation tokens, passwords, passkey secrets, or recovery codes in VMMS, logs, audit events, or the provisioning response.
4. **Use the person's approved login method.** Google is the preferred sign-in when the account is available through the configured Google broker. Password fallback remains available through the central identity service. A user may enroll a passkey after authenticating. Do not assume that an email domain is Google-managed or auto-link a Google subject to an existing password identity.
5. **Link VMMS access separately.** A reviewed bootstrap creates the initial Operator membership and Head account link. The Operator then manages approved VMMS accounts and site access. The Head assigns operational role placements. Each association is made using the verified `(issuer, subject)` and explicit owner-approved local record, never email matching.
6. **Apply only the supplied roles.** The current roster includes one separate Operator, one Head of Service Centre, one Service Advisor who also works in EV maintenance, two EV Team Leads who also work as Engineers, and four additional EV maintenance engineers/technicians (one explicitly designated as a technician). Team Lead and technical role placements are distinct; no technical, inspection, release, finance, governance, or SOP approval grants are inferred from a title. No Supervisor placement or technician reporting link is included until a person is named and approved.
7. **Rehearse before production use.** Deploy the API to isolated staging with synthetic identities and a fake or approved non-delivery adapter. Verify exact caller/audience denial, idempotent replay, changed-request conflict, identity conflict, one-time enrollment, 24-hour expiry, one-resend limit, verified enrollment, wrong-subject and replay denial, suspension and session revocation, redaction, product/site isolation, and bootstrap recovery. Complete a real authorized staging sign-in for each account type.
8. **Enable the production pilot only after review.** Review the exact user roster outside source control, verify recipients, issue individually addressed invitations, confirm enrollment, then activate VMMS membership and roles. Keep the Supervisor role unassigned until a person is named and approved. Record the operator and timestamp without copying private invitation data.

## Security and recovery controls

- Authenticate the VMMS worker as a dedicated service principal with an exact audience and one provisioning permission. Use a reviewed short-lived workload identity or mutual TLS. Keep credentials in the selected secret manager and define rotation before activation.
- Accept only an operation ID, verified destination, display name, and operation metadata. Never accept site, VMMS role, grant, permission, account status, arbitrary redirect, or provider credential from the auth client.
- Return only an opaque operation reference and allowlisted state. Treat delivery accepted as “invitation sent,” never as “enrolled” or “active.” Avoid claiming exactly-once email unless the provider supports idempotency.
- Do not automatically attach a pre-existing identity. Require an authenticated, audited owner review and proof of control for identity conflicts or address changes.
- Suspension and product-membership removal must revoke or invalidate active VMMS sessions under the approved revocation contract. Do not delete central identities as a routine offboarding step.
- Keep initial Operator bootstrap one-time, auditable, owner-controlled, and recoverable. Do not expose a reusable bootstrap secret or self-elevation route.
- Keep invitations and real identity details out of test fixtures, application logs, source control, tracker evidence, and public issue comments.

## Rollback

Stop invitation dispatch and disable the product provisioning worker first. Suspend or remove the affected VMMS membership and revoke its product sessions. If a central identity was created before VMMS activation, suspend it only after confirming it is not used by another approved Raymond Gray product. Preserve the metadata-only audit trail. Do not delete identities or erase work records to roll back a provisioning error.

## Decisions still required before production

1. Confirm the production release of this provisioning boundary after the staging implementation and verification evidence have been reviewed.
2. Confirm the one-time bootstrap operator and recovery owner. The owner has now identified the initial VMMS Operator separately from the Head; those remain different people and roles. The identity must be verified and enrolled before the VMMS bootstrap links its OIDC subject.
3. Confirm whether the named email addresses are verified destinations and whether Google is available for each person. No email-domain assumption is made.
4. Select the production invitation sender, approve its message, and define support and delivery-failure handling. The 24-hour expiry and one-resend limit are approved for staging and remain the planned production default.
5. Confirm the service-to-service authentication method, deployment host, private network policy, and secret rotation owner.
6. Keep the Supervisor role unassigned until the owner supplies a person and approves that placement. No other authority grants are part of this account setup.

Staging implementation and synthetic verification may proceed under the approval above. Until the remaining production decisions are reviewed, production invitation delivery, user provisioning and account activation remain disabled. This plan is not authorization to perform a production change.
