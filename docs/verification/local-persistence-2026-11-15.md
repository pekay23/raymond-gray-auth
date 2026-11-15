# Local identity persistence verification — 15 November 2026

## Result

`npm run test:persistence` passed against a uniquely named disposable Docker Compose project using Keycloak 26.8.2 and PostgreSQL 18.1. The synthetic `raymond-gray-dev` realm imported, published OIDC discovery, remained available after Keycloak restarted against the same PostgreSQL volume, and the test containers, volume and network were removed.

The test generated local-only bootstrap and database passwords in a temporary directory and used a dedicated loopback port. It did not read `.env`, use live identities or credentials, or stop the normal auth or VMMS development stack. The initial Keycloak cold start took about 221 seconds in this Windows environment; the test's readiness allowance was increased to 10 minutes to accommodate slow cold starts.

## Scope and limits

This verifies local realm persistence across a process restart and cleanup of the isolated test project. It does not verify production database backup/restore, Google federation, production passkey enrollment, account recovery, high availability or operational recovery targets. The production issuer and VMMS authorization redirect have separate limited preflight evidence in [production OIDC preflight](production-oidc-preflight-2026-11-14.md).
