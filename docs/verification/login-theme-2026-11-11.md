# Shared sign-in theme verification — 11 November 2026

## Result

The local Keycloak 26.8.2 login realm uses the Raymond Gray login theme and passes its isolated browser preview. This implements the existing black workshop image and logo baseline with a pale sign-in panel; it does not introduce a new artistic direction.

## Implementation

- `themes/raymond-gray/login/theme.properties` inherits Keycloak's `keycloak.v2` templates and adds only Raymond Gray styles and text. The project does not copy or replace Keycloak's login, password or provider templates, so credential flows remain provider-owned.
- The theme uses the existing optimized workshop and logo assets copied from the VMMS and platform projects. CSS selects panorama, portrait and square workshop variants for the corresponding viewport aspect ratios.
- Password sign-in and Keycloak's conditional passkey discovery remain available. The inherited social-provider region is retained; Google appears only after a Google identity provider is configured. No provider credentials or Google account were used in this check.
- Focus indicators, visible labels, narrow layouts, system error messaging and reduced-motion preferences are styled. Keycloak remains responsible for credential validation, WebAuthn challenges and error responses.

## Browser check

Command: `npm run test:theme`

The test starts a disposable preview realm on a loopback-only port, with no user accounts or real credentials. It exercises 11 profiles: 280×653, 320×568, 344×882, 390×844, 540×720, 712×853, 768×1024, 820×1180, 882×344, 1024×768 and 1440×900. It checks the sign-in controls, theme assets, password and conditional passkey UI, responsive bounds and image selection, visible invalid-login feedback, resource loads and browser errors. The preview container is removed by the test.

Result: **VERIFIED**, 5 checks, 0 errors. Browser: Edge/Chromium 157.0.4341.42. Machine-readable results and representative screenshots are in this folder; the theme-preview test does not authenticate a user or test a configured Google provider.

## Limits

This is local UI and responsive-layout evidence only. It does not establish a Google broker configuration, production origin, production security, assistive-technology review, physical-device compatibility or staff acceptance. Re-run `npm run test:theme` after Keycloak upgrades or theme changes; inspect the theme against the new provider templates before release.
