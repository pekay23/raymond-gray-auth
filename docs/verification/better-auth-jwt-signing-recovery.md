# Better Auth JWT signing recovery

## Finding

The pinned runtime is Better Auth `1.8.0-beta.10`. Its JWT plugin encrypts each stored `jwks.privateKey` with the configured Better Auth `secret`. At signing time it decrypts that value with the current secret. The runtime error `Failed to decrypt private key` therefore means the current secret does not decrypt the stored private key, or the stored row is damaged. A non-expiring key does not trigger rotation and does not repair this condition.

The installed runtime's own error guidance identifies two supported remedies: restore the exact secret used to encrypt the row, or clean up the JWKS and allow a new key to be minted. Disabling private-key encryption would change the security model and is not an approved production recovery.

## Safe recovery boundary

Do not read, export or print the production secret or private key. Do not delete or edit the production `jwks` row, change `AUTH_SECRET`, disable encryption, or rotate production keys until the original secret's provenance is independently established and a rollback is approved. Deleting the row also changes the signing `kid`, invalidates any token that still depends on the old private key, and requires every relying party to consume the new JWKS. A global secret change can affect encrypted account, MFA, session and OAuth state in addition to JWT signing.

The first safe action is a read-only inventory of the secret's source, deployment history and backup ownership. If the original secret cannot be recovered, open a Better Auth support request asking for the vendor-supported key rollover procedure for this exact version and schema. The request must ask whether a staged second key, overlap period and explicit JWKS retirement operation are supported without touching unrelated encrypted data.

## Synthetic evidence

The isolated fixture verified all of the following with synthetic values only. A mismatched secret fails to decrypt the stored key. Restoring the original secret signs successfully with the same `kid`; the JWKS remains byte-for-byte equivalent. Correct issuer and audience verification succeeds. Account sign-in, MFA step-up, authorization-code exchange, token replay denial and session revocation continue to pass. Automatic rotation does not run while the existing key has `expiresAt = NULL`.

The live production endpoint and JWKS were inspected without exposing secret or private-key values. Production currently has an existing non-expiring key. No production row or secret was changed.

## Password recovery boundary

Better Auth has a maintained `request-password-reset` and `reset-password` API, but enabling it requires an email sender callback. The stock reset flow is email possession based and does not by itself preserve this service's MFA assurance requirement. It must not be enabled for social-only accounts as a way to create a new password. The current safe path remains explicit password addition from the signed-in account page after fresh MFA. Google-only accounts continue to use Google sign-in and retain their existing MFA state.

## Vendor support request draft

Subject: Better Auth 1.8.0-beta.10 JWT signing key cannot decrypt stored JWKS private key

We run Better Auth 1.8.0-beta.10 with the JWT plugin and database-backed JWKS. The deployed service returns `Failed to decrypt private key` during OAuth token exchange. The existing JWKS row has a non-expiring key and its public key is still served correctly. We have not deleted or edited the row, changed the encryption secret, or disabled private-key encryption.

Please provide the supported recovery and rollover procedure for this version. In particular, confirm whether an administrator-supported second-key overlap can be created, how the old `kid` should remain available for verification, what token and session effects are expected, and how to roll back if the restored secret or replacement key is rejected. Please also confirm whether any supported operation is safe when the original encryption secret is unavailable, and whether it affects Better Auth's encrypted account, MFA, session or OAuth data.

No production credentials, secret values or private key material are included in this request.

## Test-environment reset evidence

On 24 December 2026, the owner authorized a reset because the deployment has no real users and only three test identities. The production Neon branch retained the three `user` and account records. The reset removed sessions, OAuth access tokens, OAuth assertions and consents, verification rows, two-factor enrollments and the old JWKS row. User MFA flags were cleared so each test identity must enroll MFA again. A new high-entropy `AUTH_SECRET` was generated locally and uploaded through Wrangler without printing the value.

The Cloudflare secret change created deployment `2009e542-015f-4462-81f0-5dd2b61be677`. The canonical `/api/auth/jwks` endpoint returned HTTP 200 and a newly minted EdDSA key after the reset. Existing test sessions and MFA enrollments are intentionally invalid and must not be reused.
