
## 18 November hosted integration follow-up

Current auth Preview: `https://raymond-gray-auth-1l0gdpfvf-pekay23s-projects.vercel.app` (`dpl_8TFo5XokAhCxmp5siJY4P7JFFex8`), protected by Vercel Authentication and isolated from production. Local browser OIDC verification passes consent, PKCE exchange, ID-token validation and MFA assurance. The hosted consent-details endpoint still returns HTTP 400 for a fresh synthetic account, so hosted VMMS sign-in is not yet verified. Keep this integration task open; no production DNS or existing Keycloak change has been made.
