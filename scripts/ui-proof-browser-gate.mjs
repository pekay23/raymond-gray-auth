// Install only in a protected Playwright runner. Never use global extraHTTPHeaders:
// browsers may forward those headers to the application's callback origin.
export const authStagingOrigin='https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
export async function installAuthStagingGate(context,gateToken) {
  if(typeof gateToken!=='string'||gateToken.length<24||gateToken.length>256) throw Error('staging gate unavailable');
  await context.route(url=>url.origin===authStagingOrigin,async route=>{
    const request=route.request();
    if(new URL(request.url()).origin!==authStagingOrigin) throw Error('unexpected staging origin');
    const headers=await request.allHeaders();
    headers['x-rg-staging-token']=gateToken;
    // Never follow redirects with the protected header. The browser follows the
    // response independently, and the route is matched again on each request.
    const response=await route.fetch({headers,maxRedirects:0});
    await route.fulfill({response});
  });
}
