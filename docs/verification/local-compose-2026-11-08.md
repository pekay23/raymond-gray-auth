# Local identity service smoke check

Date: 8 November 2026. Scope: local Docker development startup only.

## Result

- `docker compose --env-file .env.example config --quiet`: passed before creating local credentials.
- Docker Engine: 29.9.2.
- `docker compose up -d`: started isolated PostgreSQL 18.1 and Keycloak 26.8.2; first Keycloak boot took about 146 seconds in this Windows Docker environment.
- `docker compose up -d` with the versioned realm import: passed; Keycloak logged `Realm 'raymond-gray-dev' imported` and `Import finished successfully`.
- PostgreSQL container reported healthy. It has no published host port.
- Keycloak published port is bound to `127.0.0.1:8080`, not a LAN or public interface.
- `GET http://localhost:8080/realms/raymond-gray-dev/.well-known/openid-configuration`: HTTP 200.
- The VMMS local confidential OIDC client was registered with one exact loopback callback, standard authorization-code flow, no implicit/password grants, and PKCE S256. The verifier now checks these client properties instead of asserting that no application client exists.
- Bootstrap credentials were generated into ignored local `.env`; secret values were not read back or printed.

## Not verified

The local VMMS OIDC client, synthetic user mapping, VMMS authorization-code callback and passkey enrollment/sign-in ceremony are now verified in the [VMMS local OIDC report](../../../raymond-gray-vmms/docs/verification/oidc-local-2026-11-08.md) and [shared passkey report](../../../raymond-gray-vmms/docs/verification/shared-passkey-local-2026-11-08.md). Google federation, production invitation/provisioning workflow, central logout, physical-device coverage and production operations remain unverified. `start-dev` is strictly a local setup and is explicitly not production configuration. This evidence does not establish production readiness or platform compatibility.
