export function hasFreshMfa(session, user, now = Date.now()) {
  // Users without 2FA enabled don't need MFA verification
  if (user?.twoFactorEnabled !== true) return true;
  const verifiedAt = session?.twoFactorVerifiedAt && new Date(session.twoFactorVerifiedAt).getTime();
  return session?.twoFactorVerified === true && Number.isFinite(verifiedAt) && verifiedAt <= now + 30000 && verifiedAt > now - 10 * 60 * 1000;
}
