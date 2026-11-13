# Raymond Gray Auth — Free-Tier Production Deployment

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│ Cloudflare DNS + TLS                                            │
│  auth.raymond-gray.org  ──────► Fly.io Keycloak (443/8443)     │
│  vmms.raymond-gray.org  ──────► Cloudflare Pages (VMMS Web)    │
│  api.raymond-gray.org   ──────► Fly.io VMMS API (via Worker)   │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
                    ┌───────────────────────┐
                    │ Fly.io PostgreSQL     │
                    │ (raymond-gray-auth-db)│
                    └───────────────────────┘
```

---

## Prerequisites

```bash
# Install Fly CLI
curl -L https://fly.io/install.sh | sh
fly auth login

# Verify auth
fly auth whoami
```

---

## Step 1: Create PostgreSQL (Free Tier)

```bash
# Create managed PostgreSQL (free: 1 shared-cpu, 2GB volume, always-free on Fly.io)
fly postgres create \
  --name raymond-gray-auth-db \
  --region iad \
  --vm-size shared-cpu-1x \
  --volume-size 2

# Output example:
# Postgres cluster raymond-gray-auth-db created
# Username: postgres
# Password: xxxxxxxxxxxx
# Hostname: raymond-gray-auth-db.internal
# Connection string: postgres://postgres:xxxxxxxxxxxx@raymond-gray-auth-db.internal:5432

# SAVE THE PASSWORD — you'll need it for Keycloak secrets
export PG_PASSWORD="<password-from-output>"
```

---

## Step 2: Deploy Keycloak to Fly.io

```bash
cd C:\Projects\raymond-gray-auth

# Create app (no deploy yet)
fly launch --no-deploy --name raymond-gray-auth --region iad --copy-config fly.auth.toml

# Create persistent volume for Keycloak data
fly volumes create keycloak_data --size 1 --region iad --app raymond-gray-auth

# Set secrets (REQUIRED)
fly secrets set KEYCLOAK_ADMIN_PASSWORD="<secure-admin-password>" -a raymond-gray-auth
fly secrets set KC_DB_PASSWORD="$PG_PASSWORD" -a raymond-gray-auth

# Deploy
fly deploy --config fly.auth.toml

# Verify
fly logs -a raymond-gray-auth
# Wait for "Keycloak started" and health checks passing
```

---

## Step 3: Configure Cloudflare DNS

1. **Cloudflare Dashboard** → DNS → Records
2. Add:
   - Type: `CNAME`, Name: `auth`, Target: `raymond-gray-auth.fly.dev`, Proxy: **On**
   - (Optional) `CNAME`, Name: `auth-preview`, Target: `raymond-gray-auth-preview.fly.dev`, Proxy: **On**

3. **SSL/TLS** → Overview → Full (strict)

---

## Step 4: Configure Keycloak Realm (Production)

1. Access admin console: `https://auth.raymond-gray.org/admin`
2. Login: `admin` / `KEYCLOAK_ADMIN_PASSWORD`
3. **Create Realm**: `raymond-gray`
4. **Import Production Realm** (create from dev realm, adjust):
   - Display Name: "Raymond Gray"
   - Login Theme: `raymond-gray` (copy theme from this repo to prod Keycloak)
   - SSL Required: `all`
   - WebAuthn RP ID: `auth.raymond-gray.org`
   - Password Policy: `length(12) and upperCase(1) and lowerCase(1) and digits(1) and specialChars(1)`
   - Access Token Lifespan: `300` (5 min)
   - SSO Session Idle: `1800` (30 min)
   - SSO Session Max: `28800` (8 hours)

5. **Create Client** for VMMS:
   - Client ID: `vmms-web-prod`
   - Client Type: `openid-connect`
   - Root URL: `https://vmms.raymond-gray.org`
   - Valid Redirect URIs: `https://vmms.raymond-gray.org/api/v1/auth/oidc/callback`
   - Web Origins: `https://vmms.raymond-gray.org`
   - Access Type: `confidential`
   - Standard Flow: `ON`
   - Direct Access Grants: `OFF`
   - Service Accounts: `ON` (for backchannel logout)
   - **Save → Copy Client Secret** → Add to VMMS GitHub secret `OIDC_CLIENT_SECRET`

6. **Configure Mappers** (Client → Mappers → Create):
   - `groups` → Group Membership mapper
   - `roles` → User Realm Role mapper
   - `site_access` → Custom protocol mapper (for VMMS site membership)

---

## Step 5: Copy Theme to Production Keycloak

```bash
# From local machine
cd C:\Projects\raymond-gray-auth

# Package theme
tar -czf raymond-gray-theme.tar.gz themes/raymond-gray

# Upload to Keycloak pod (requires fly ssh)
fly ssh console --app raymond-gray-auth -C "mkdir -p /opt/keycloak/themes"
fly ssh console --app raymond-gray-auth -C "tar -xzf - -C /opt/keycloak/themes" < raymond-gray-theme.tar.gz

# Restart Keycloak to pick up theme
fly apps restart --app raymond-gray-auth
```

---

## Step 6: GitHub Secrets for VMMS

Add to `raymond-gray/vmms` repo (Settings → Secrets → Actions):

| Secret | Value |
|--------|-------|
| `OIDC_ISSUER` | `https://auth.raymond-gray.org/realms/raymond-gray` |
| `OIDC_CLIENT_ID` | `vmms-web-prod` |
| `OIDC_CLIENT_SECRET` | `<from Keycloak client>` |
| `OIDC_CALLBACK_URL` | `https://vmms.raymond-gray.org/api/v1/auth/oidc/callback` |

---

## Step 7: Local Development (Unchanged)

```bash
cd C:\Projects\raymond-gray-auth
python scripts/init-local-env.py
docker compose up -d
python scripts/verify-local-realm.py
# Local Keycloak at http://localhost:8080 (realm: raymond-gray-dev)
```

---

## Free Tier Limits

| Resource | Fly.io Free Tier | Usage |
|----------|------------------|-------|
| VMs | 3 shared-cpu-1x | Keycloak (1) + VMMS API (1) + ClamAV (1) = **3** ✅ |
| Volumes | 3 GB | Keycloak (1GB) + PG (2GB) = **3 GB** ✅ |
| PostgreSQL | Included with VM | 1 cluster ✅ |
| Bandwidth | 160 GB/mo | Sufficient ✅ |

**Note**: If you also need VMMS API PostgreSQL, use **Neon free tier** (0.5 GB) instead of second Fly PG.

---

## Verification

| Check | Command |
|-------|---------|
| Keycloak Health | `curl https://auth.raymond-gray.org/health/ready` |
| Realm Exists | `curl https://auth.raymond-gray.org/realms/raymond-gray/.well-known/openid-configuration` |
| Theme Loads | Visit `https://auth.raymond-gray.org/realms/raymond-gray/account` |
| VMMS OIDC Flow | Test sign-in at `https://vmms.raymond-gray.org` |

---

## Rollback

```bash
# Keycloak
fly deploy --image quay.io/keycloak/keycloak:25.0 --app raymond-gray-auth

# PostgreSQL (PITR)
fly postgres restore --app raymond-gray-auth-db --timestamp <ISO8601>
```

---

## Security Checklist

- [ ] `KEYCLOAK_ADMIN_PASSWORD` > 32 chars, stored in Fly secrets only
- [ ] `KC_DB_PASSWORD` = Fly Postgres password, stored in Fly secrets only
- [ ] Cloudflare TLS: Full (strict)
- [ ] Keycloak `sslRequired: all`
- [ ] Client secret rotated annually
- [ ] Admin console access restricted (IP allowlist or Cloudflare Access)
- [ ] Brute force protection enabled (default in realm)
- [ ] Backup: Fly Postgres PITR + Keycloak volume snapshots