# Local identity persistence and teardown verification — 11 November 2026

## Result

`npm run test:persistence` passed against a uniquely named disposable Docker Compose project using Keycloak 26.8.2 and PostgreSQL 18.1. A synthetic realm published its OIDC discovery document, remained available after Keycloak restarted against the same PostgreSQL volume, and its test containers, database volume and network were removed afterward.

The test generates random local-only bootstrap/database passwords in an OS temporary directory, selects an available loopback port, and writes machine-readable results to [`persistence-results.json`](persistence-results.json). It does not read the project's `.env`, use real identities, or stop the normal `raymond-gray-auth` or VMMS development stack.

## Run history

The first runner attempt used a fixed port that was already occupied and left its uniquely labeled project behind because cleanup was initially armed only after startup succeeded. The exact generated project was found by its Compose label and removed; its containers, volume and network are confirmed absent. The runner now selects an available loopback port, arms cleanup before startup, and includes a fallback that removes only resources carrying that same unique Compose project label. A fresh end-to-end run passed through normal Compose teardown. The fallback removal branch is implemented but has not been forced through a fault-injection test.

## Scope and limits

This proves local realm persistence across a Keycloak process restart and verifies cleanup for the disposable test project. It does not prove host/database backup and restore, production high availability, production credentials, Google federation, or operational recovery targets. The production issuer now responds publicly; account-level sign-in, logout, backup/restore and recovery remain unverified.
