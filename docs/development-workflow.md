# RG Auth development workflow

## Source and generated files

Edit browser code in `identity/beta-evaluation/web/client/`. The build copies these files into `public/assets/` for the static hosting adapters. The copied files are ignored by Git. Passkey and QR bundles are built from their respective entry points in `web/`.

Run `bun run build:web` from `identity/beta-evaluation` after editing browser code. The local servers also build the UI on startup. The Cloudflare preparation script builds the UI before staging its assets. The Vercel preparation command builds the browser assets before copying deployment inputs.

## Local checks

| Command from the repository root | Coverage |
| --- | --- |
| `bun run test:unit` | Synthetic identity, MFA, control-plane, client editor and provisioning unit tests |
| `bun run test:ui` | Builds the UI and runs the synthetic browser navigation test |
| `bun run audit:repository` | Tracked file counts and sizes from filesystem metadata |

The browser test needs Playwright Chromium or a Chrome executable provided through `RG_TEST_CHROME`. Infrastructure and hosted checks have separate scripts. Review their configuration and authorization before running them.

## Code boundaries

- `handler.mjs` routes identity requests and enforces request policy.
- `client-registration-policy.mjs` validates the permitted client registration configuration.
- `control-plane.mjs` authorizes and performs identity administration mutations.
- `admin-read-model.mjs` provides authorized record and audit queries.
- `asset-manifest.mjs` supplies the shared local asset map.
- Product authorization remains in each product.

## Retained assets and archives

The high-resolution files in `public/images/logos/` include source artwork and variants used by historical material. The active interface uses `rg-logo-dark.png`. Historical Keycloak theme images remain available for that theme. Review consumers before removing any source artwork.

Private session archives and deployment staging copies are excluded from Git. Existing local copies remain in place. Removing a file from tracking does not remove it from Git history. Review historical exposure through the appropriate security process.
