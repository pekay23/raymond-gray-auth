// Chromium applies form-action to the redirect following the confirmation POST.
// Keep the exception limited to the fixed VMMS callback origin. Better Auth still
// validates the client and exact registered post-logout redirect URI.
const authOrigin = 'https://auth.raymond-gray.org';
const vmmsCallback = 'https://vmms.raymond-gray.org/api/v1/auth/oidc/logout/callback';

export function allowVmmsLogoutConfirmationRedirect(request, response) {
  const url = new URL(request.url);
  const params = url.searchParams;
  if (request.method !== 'GET' || url.origin !== authOrigin ||
      url.pathname !== '/api/auth/oauth2/end-session' ||
      params.getAll('client_id').length !== 1 || !params.get('client_id') ||
      params.getAll('post_logout_redirect_uri').length !== 1 ||
      params.get('post_logout_redirect_uri') !== vmmsCallback ||
      response.status !== 200 || !response.headers.get('content-type')?.toLowerCase().includes('text/html')) return response;
  const policy = response.headers.get('content-security-policy');
  if (!policy?.includes('form-action \'self\';')) return response;
  const headers = new Headers(response.headers);
  headers.set('content-security-policy', policy.replace('form-action \'self\';', 'form-action \'self\' https://vmms.raymond-gray.org;'));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
