# VMMS Audit Note: auth.raymond-gray.org 404 — Root Cause and Fix

**Date:** 2026-11-23  
**Auditor:** VMMS agent (read-only audit; no main files modified)  
**Impact:** VMMS production login (`vmms.raymond-gray.org`) is blocked: `/api/v1/auth/oidc/start` returns 500 because the API's OIDC discovery call to `auth.raymond-gray.org` fails (HTTP 404).

## Symptom

- `https://auth.raymond-gray.org/` → HTTP 404
- `https://auth.raymond-gray.org/api/auth/.well-known/openid-configuration` → HTTP 404
- VMMS API `/api/v1/auth/oidc/start` → HTTP 500 (`{"error":{"code":"INTERNAL",...}}`)
- Vercel project `raymond-gray-auth` (`prj_ZHwGsWF9J4D0xudMJ2V4hEiRxf5M`) production deployment is READY/PROMOTED, custom domain `auth.raymond-gray.org` attached & verified, but serves 404 on every path (even with SSO bypass token).

## Root cause

The auth app is a **Vercel serverless/edge function** (default export `{ fetch(request) }` in `identity/beta-evaluation/api/index.mjs`), but the Vercel project has **no build configuration**:

- `framework`: None
- `buildCommand`: None
- `outputDirectory`: None
- `rootDirectory`: None

Build log confirms: "Build Completed in /vercel/output [123ms]", "Skipping cache upload because no files were prepared", "Cloning ... (Commit: 3cd61af)". Vercel cloned the repo, found nothing to build, and deployed an empty output → 404 everywhere.

There is no `vercel.json` in the auth repo and no `api/` directory at the repo root, so Vercel cannot detect or build the function. The project was likely linked but never configured for the Bun-based auth app.

## Evidence

- Vercel project settings: framework=None, buildCommand=None, outputDirectory=None, rootDirectory=None, nodeVersion=22.x.
- Build log: "Build Completed in /vercel/output [123ms]", "no files were prepared".
- With SSO bypass token (`dINZg0wAsZuY3z3tiZlbSixrIglK2vNN`), deployment URL still returns 404 NOT_FOUND.
- Auth app entry point: `identity/beta-evaluation/api/index.mjs` exports `default { async fetch(request) }` (edge-function style).
- `package.json`: `"start:admin": "bun identity/beta-evaluation/api/index.mjs"`, runtime is Bun.
- VMMS OIDC client is registered in auth DB (`raymond_gray_auth_managed.oauthClient`, clientId `iWhmINEHowvMTCbzcFLfjUPkLgLeDFDr`, redirect `https://vmms.raymond-gray.org/api/v1/auth/oidc/callback`) — confirmed present.

## Fix (auth team action, not VMMS)

Configure the Vercel project to build/deploy the auth function. Options:

1. **Add a `vercel.json` at the auth repo root** pointing Vercel at the function entry, e.g.:
   ```json
   {
     "functions": {
       "identity/beta-evaluation/api/index.mjs": { "runtime": "edge" }
     },
     "rewrites": [{ "source": "/(.*)", "destination": "/identity/beta-evaluation/api/index.mjs" }]
   }
   ```
   (Adjust paths/runtime to match the actual entry and Vercel's supported runtimes; Bun may require the Node runtime with a wrapper or `@vercel/bun`.)
2. **Or move/copy the entry to `api/index.mjs`** (Vercel's conventional serverless function location) and ensure dependencies install.
3. Set the auth project's `buildCommand`/`installCommand` if a build step is needed (e.g. `bun install`), and `outputDirectory` if static assets are served from `identity/beta-evaluation/public`.
4. Ensure required env vars (DB URL, OIDC secrets, `VERCEL_ENV`) are set in the Vercel project's production environment.
5. Redeploy: `vercel deploy --prod` from the auth repo (or via Vercel API with gitSource ref=main).
6. Verify: `curl https://auth.raymond-gray.org/api/auth/.well-known/openid-configuration` must return JSON with the issuer.

Alternative: if Vercel cannot run the Bun app, deploy auth to a platform that supports Bun (e.g. Fly.io/Docker using the existing `Dockerfile`/`Dockerfile.admin`) and repoint the Cloudflare `auth` CNAME to that host. Either way, `auth.raymond-gray.org` must serve the OIDC endpoints.

## VMMS side (already done, do not change)

- `vmms.raymond-gray.org` landing page + `/api/v1/health` → `{"status":"ready"}` (JSON).
- `/api/v1/auth/oidc/start` → 302 to auth with `client_id=iWhmINEHowvMTCbzcFLfjUPkLgLeDFDr` and callback `https://vmms.raymond-gray.org/api/v1/auth/oidc/callback` (verified 2026-11-22 when auth was reachable).
- Production VMMS Neon DB migrated (106 migrations), `vmms_runtime` role provisioned, `DATABASE_URL`/`SESSION_SECRET`/OIDC secret set in Vercel API project.
- Cloudflare DNS for `api.raymond-gray.org` correctly points to Vercel API project.

## Do not

- Do not create VMMS tables/roles/branches in the auth Neon project (separation requirement).
- Do not modify VMMS main files from the auth repo; coordinate via this doc.

## Verification after fix

From VMMS side, re-run:
```
curl -sS https://auth.raymond-gray.org/api/auth/.well-known/openid-configuration
curl -sS -o /dev/null -D - https://vmms.raymond-gray.org/api/v1/auth/oidc/start   # expect 302
```
