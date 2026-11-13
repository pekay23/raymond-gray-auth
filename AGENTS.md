# Agent instructions

- Treat `/docs/architecture.md` and `/docs/oidc-client-contract.md` as the source of truth.
- This is a shared identity provider project. Never implement application business roles, site membership, customer/vehicle grants, VMMS work authorization or financial approvals here.
- Do not read or print `.env` files or credentials. Local configuration must use synthetic values; secrets are not committed.
- Do not connect to product databases or a live identity provider while working locally.
- Do not expose the development compose stack to a public interface or apply it to production.
- Use maintained OIDC/WebAuthn implementations; do not create custom credential, token-exchange or passkey-challenge protocols.
- Production DNS, Google OAuth credentials, hosting, secret-store values and user provisioning require an explicit reviewed implementation plan.
