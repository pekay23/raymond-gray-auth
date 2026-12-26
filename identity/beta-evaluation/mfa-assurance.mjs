export function hasFreshMfa(session, user, now = Date.now()) {
  // Never assert MFA assurance or allow MFA-protected actions for unenrolled identities.
  if (user?.twoFactorEnabled !== true) return false;
  const verifiedAt = session?.twoFactorVerifiedAt && new Date(session.twoFactorVerifiedAt).getTime();
  return session?.twoFactorVerified === true && Number.isFinite(verifiedAt) && verifiedAt <= now + 30000 && verifiedAt > now - 10 * 60 * 1000;
}
