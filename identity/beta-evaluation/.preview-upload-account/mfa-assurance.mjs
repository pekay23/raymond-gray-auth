// Admin actions require recent MFA; keep this aligned with the production admin session window.
export function hasFreshMfa(session, user, now = Date.now()) {
  const verifiedAt = session?.twoFactorVerifiedAt && new Date(session.twoFactorVerifiedAt).getTime();
  return user?.twoFactorEnabled === true && session?.twoFactorVerified === true && Number.isFinite(verifiedAt) && verifiedAt <= now + 30000 && verifiedAt > now - 2 * 60 * 60 * 1000;
}
