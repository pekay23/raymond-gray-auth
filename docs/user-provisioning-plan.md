# Shared identity user provisioning plan

**Status: draft for owner review.** This plan does not create identities, send invitations, change a production provider, or grant access. The owner supplied an initial staff roster in chat for production setup; names and addresses are deliberately not copied into this repository.

## Goal and boundaries

Allow Raymond Gray products to create individual central sign-in identities through a controlled process, then link each verified identity to only the product account and access approved for that person.

Shared auth owns central identities, login methods, email verification, enrollment, recovery, passkeys, and central session revocation. Each product owns its account, organization/site membership, roles, and permissions. A central account or invitation never grants a product role, site access, technical sign-off, financial approval, or customer-data access.

The first requested use is VMMS at one service centre. The same service must support future Raymond Gray products through separate product clients and narrowly scoped service identities. No product receives Keycloak administrator credentials. No email address is an identity key, and matching email alone must never auto-link accounts.

## Current evidence and gaps

- The production OIDC discovery endpoint and exact VMMS web callback have passed an unauthenticated preflight. A hostile redirect was rejected.
- No real production sign-in, token exchange, VMMS production callback session, central logout, Google login, email delivery, or passkey enrollment was verified.
- VMMS has a durable Operator request queue and a local fake-provider worker contract. It has no connected production shared-auth provisioning client.
- The auth service has no reviewed product-facing account-provisioning API or invitation delivery path. Local Keycloak fixture scripts are test tools and must not be reused for production.
- The first VMMS Operator and first Head role placement require a separate, one-time reviewed bootstrap. The Head must not be silently made the VMMS Operator.

## Proposed production flow

1. **Prepare the environment.** Confirm the production issuer, exact VMMS client and callback, TLS, production service ownership, private network path, and secret-manager locations. Keep Google provider configuration, email delivery, and product provisioning credentials separate from repository files.
2. **Create central identities through shared auth.** Add a private, versioned, idempotent API callable only by the VMMS provisioning worker. Persist an operation before external work. A repeated operation ID and identical request returns the same outcome; changed data under the same ID conflicts. An existing central identity becomes a manual review outcome. Never link by email.
3. **Verify the person.** Send a one-time invitation to the supplied address through an owner-approved sender. Require verified enrollment before issuing a stable OIDC subject to the product. Do not place invitation tokens, passwords, passkey secrets, or recovery codes in VMMS, logs, audit events, or the provisioning response.
4. **Use the person's approved login method.** Google is the preferred sign-in when the account is available through the configured Google broker. Password fallback remains available through the central identity service. A user may enroll a passkey after authenticating. Do not assume that an email domain is Google-managed or auto-link a Google subject to an existing password identity.
5. **Link VMMS access separately.** A reviewed bootstrap creates the initial Operator membership and Head account link. The Operator then manages approved VMMS accounts and site access. The Head assigns operational role placements. Each association is made using the verified `(issuer, subject)` and explicit owner-approved local record, never email matching.
6. **Apply only the supplied roles.** The current roster includes one separate Operator, one Head of Service Centre, one Service Advisor who also works as a technician/engineer, two EV Team Leads who also work as engineers, and other EV technicians/engineers. Team Lead and technical role placements are distinct; no technical, inspection, release, finance, governance, or SOP approval grants are inferred from a title. No Supervisor placement is included until a person is named and approved.
7. **Rehearse before production use.** Deploy the API to isolated staging with synthetic identities and a fake or approved non-delivery adapter. Verify exact caller/audience denial, idempotent replay, changed-request conflict, identity conflict, one-time verified enrollment, wrong-subject and replay denial, suspension and session revocation, redaction, product/site isolation, and bootstrap recovery. Complete a real authorized staging sign-in for each account type.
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

## Owner decisions required before implementation

1. Approve this provisioning boundary and authorize implementation of the product-facing shared-auth API.
2. Confirm the one-time bootstrap operator and recovery owner. The owner has already named the initial VMMS Operator separately from the Head; those remain different people and roles.
3. Confirm whether the named email addresses are verified destinations and whether Google is available for each person. No email-domain assumption is made.
4. Select the invitation sender, message approval, expiry, resend, support, and delivery-failure procedure.
5. Confirm the service-to-service authentication method, deployment host, private network policy, and secret rotation owner.
6. Keep the Supervisor role unassigned until the owner supplies a person and approves that placement. No other authority grants are part of this account setup.

Until these items are reviewed and staging checks pass, the production provisioning API and invitation worker remain disabled. This plan is an implementation proposal, not a production change authorization.
