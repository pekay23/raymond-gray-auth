export function hasFreshMfa(session, user, now = Date.now()) {
  // Never assert MFA assurance or allow MFA-protected actions for unenrolled identities.
  if (user?.twoFactorEnabled !== true) return false;
  const verifiedAt = session?.twoFactorVerifiedAt && new Date(session.twoFactorVerifiedAt).getTime();
  return session?.twoFactorVerified === true && Number.isFinite(verifiedAt) && verifiedAt <= now + 30000 && verifiedAt > now - 10 * 60 * 1000;
}

// acr_values is advisory. An essential ID-token claim requests this exact
// assurance and can trigger an interactive step-up before consent.
export function requestsEssentialMfa(query) {
  try {
    const acr = JSON.parse(query.get('claims') || '{}')?.id_token?.acr;
    const level = 'urn:raymond-gray:auth:mfa';
    return acr?.essential === true && (acr.value === level || Array.isArray(acr.values) && acr.values.includes(level));
  } catch { return false; }
}
