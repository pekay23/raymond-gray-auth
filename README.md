# Raymond Gray Auth

17 November 2026 replacement direction: the owner rejects Railway and user-managed containers and reaffirmed explicit account linking. The leading candidate is self-managed Better Auth on Vercel Node Functions using the existing Neon `raymond_gray_auth` database; Neon Managed Auth is not recommended because its current managed feature set does not meet the required staff MFA contract. See the [managed-services redesign plan](docs/managed-services-redesign-plan-2026-11-16.md). The candidate is not implemented or production-selected. The Keycloak/Railway descriptions below document existing behavior, not the future deployment target.

Shared authentication service for Raymond Gray products. The canonical production hostname is `auth.raymond-gray.org`, deployed on Railway from the repository `Dockerfile`. The local-only development stack is loopback-only and must not be exposed publicly.

Read the [identity architecture](docs/architecture.md) and the cross-project [OIDC client contract](docs/oidc-client-contract.md) before registering or integrating an application. Product roles, site access, customer relationships and business permissions stay in each product.

The program-wide implementation plan and task tracker remain in the VMMS source-of-truth documents: [`shared identity`](../raymond-gray-vmms/docs/architecture/shared-identity.md), [`hosting strategy`](../raymond-gray-vmms/docs/architecture/hosting-strategy.md), and [`implementation tracker`](../raymond-gray-vmms/docs/delivery/implementation-tracker.md). Identity-specific work is tracked there so one task queue covers the cross-repository rollout.

## Production deployment

Keycloak runs on Railway from the repository `Dockerfile` (`start --optimized --http-enabled=true --import-realm`) against Railway PostgreSQL. Cloudflare DNS already points `auth.raymond-gray.org` at the Railway service with Full (strict) TLS. The admin console is at `https://auth.raymond-gray.org/admin`; realm and client configuration is performed there or via the admin REST API. See [DEPLOYMENT.md](DEPLOYMENT.md).

## Local development

1. Install Docker Desktop and run `python scripts/init-local-env.py` to create ignored, local-only secrets, or copy `.env.example` and replace every `REPLACE_...` value.
2. Start with `docker compose up -d` and wait until both services report healthy with `docker compose ps`.
3. Visit `http://localhost:8080` and sign in with the local bootstrap admin values from `.env`. Use `localhost` for browser testing because the development passkey RP ID is `localhost`.
4. Run `python scripts/verify-local-realm.py` to confirm the imported realm and selected local policies. The script reports no secrets.
5. Create only synthetic test users and clients. Do not use live accounts or production credentials.

## Local verification

- `bun run test:theme` checks the Raymond Gray login theme and provider-owned password/passkey controls across 11 browser viewport profiles using a disposable realm. See [theme verification](docs/verification/login-theme-2026-11-11.md).
- `bun run test:persistence` creates a separate disposable Keycloak/PostgreSQL project, verifies that the realm survives a Keycloak restart, then removes that project's containers, volume and network. See the [latest persistence verification](docs/verification/local-persistence-2026-11-15.md).
- `AUTH_KEYCLOAK_PORT` in the local `.env` controls the loopback host port; it defaults to `8080`. It does not configure a public listener.

## Local passkey browser verification

With the local auth stack, VMMS API/web development servers, and synthetic VMMS identity configured, run `bun install --frozen-lockfile`, `bunx playwright install chromium`, then `bun run test:passkey`. This uses a headless Chromium virtual authenticator to exercise VMMS sign-in, Keycloak enrollment/passwordless sign-in, the real VMMS callback and local session/logout. It removes the test credential and restores the user's prior required actions. It never prints local passwords or tokens. Run it only against the isolated local development stack. The evidence and limits are recorded in the [VMMS verification report](../raymond-gray-vmms/docs/verification/shared-passkey-local-2026-11-08.md).

The imported development realm is defined in `realm-import/raymond-gray-dev-realm.json`. Local passkey enrollment and passwordless sign-in were exercised with a virtual authenticator; the report explains the physical-device limits. VMMS is the first local OIDC relying-party integration: its local Keycloak authorization-code flow and VMMS session are recorded in the [VMMS OIDC verification report](../raymond-gray-vmms/docs/verification/oidc-local-2026-11-08.md) and [integration design](../raymond-gray-vmms/docs/architecture/oidc-vmms-integration.md). Google federation, physical authenticator/browser coverage and production verification remain open.

The development stack binds to loopback and uses `start-dev`; it is intentionally unsuitable for production. Do not forward its port, put Cloudflare in front of it, or reuse its database/credentials for any hosted environment.

## Credential hygiene

Several ad-hoc `.mjs` scripts in the repository root connect to the production Railway PostgreSQL with a hardcoded password. This is a live credential in the working tree and must be rotated and removed. See [DEPLOYMENT.md](DEPLOYMENT.md#credential-hygiene). Never commit secrets; use Railway environment variables or a secret manager instead.
