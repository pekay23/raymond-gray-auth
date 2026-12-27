// One approved hosted synthetic fixture; no real credentials or external requests.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { createLocalJWKSet, jwtVerify } from 'jose';
const preview='https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
export async function verifyHostedFixture({fixtureId,password,token,phase}) {
  const email=`stage-review-${fixtureId}@example.test`;
  const userId=`stage-review-user-${fixtureId}`;
  const clientId=`stage-review-client-${fixtureId}`;
  let browser;
  try {
  phase('locked browser launch');
  browser=await chromium.launch({headless:true,env:{PATH:process.env.PATH,HOME:process.env.HOME,LANG:'C.UTF-8'}});
  const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block',extraHTTPHeaders:{'x-rg-staging-token':token}});
  let externalRequests=0;const errors=[];
  const callback=`${preview}/evaluation/callback`;
  await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin===preview&&url.pathname==='/evaluation/callback')return route.fulfill({status:200,contentType:'text/plain',body:'Synthetic callback only'});if(url.origin===preview)return route.continue();externalRequests++;return route.abort();});
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.name));
  const cdp=await context.newCDPSession(page);await cdp.send('WebAuthn.enable');
  const {authenticatorId}=await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
  const session=async()=>(await context.request.get(`${preview}/api/auth/get-session`,{maxRedirects:0})).json();
  const admin=async()=>(await context.request.get(`${preview}/api/auth/managed/admin/overview`,{maxRedirects:0})).status();
  const verifier=randomBytes(32).toString('base64url');
  const nonce=randomUUID(),state=randomUUID();
  const params=new URLSearchParams({response_type:'code',client_id:clientId,redirect_uri:callback,scope:'openid profile',state,nonce,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
  phase('normal OAuth sign-in and MFA enrollment');
  await page.goto(`${preview}/api/auth/oauth2/authorize?${params}`);
  await page.locator('#email').fill(email);await page.locator('#password').fill(password);await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.getByRole('button',{name:'Start setup'}).waitFor({timeout:15000});
  assert.equal(await admin(),403);
  await page.locator('#enroll-password').fill(password);await page.getByRole('button',{name:'Start setup'}).click();
  await page.locator('#setup-key').waitFor({state:'visible',timeout:15000});
  const factor=new TextDecoder().decode(base32.decode(await page.locator('#setup-key').textContent()));
  const otp=()=>createOTP(factor).totp();
  await page.locator('#setup-code').fill(await otp());await page.getByRole('button',{name:'Finish setup'}).click();
  await page.locator('#backup-codes-saved').check();await page.locator('#finish-enrollment').click();
  await page.waitForURL(url=>url.pathname==='/consent',{timeout:15000});
  await page.waitForFunction(()=>document.querySelector('#consent-description')?.textContent!=='Checking application details…');
  await page.getByRole('button',{name:'Continue',exact:true}).click();
  await page.waitForURL(url=>url.origin===preview&&url.pathname==='/evaluation/callback',{timeout:15000});
  const returned=new URL(page.url());assert.equal(returned.searchParams.get('state'),state);assert.ok(returned.searchParams.get('code'));
  const exchange=await fetch(`${preview}/api/auth/oauth2/token`,{method:'POST',redirect:'error',headers:{'x-rg-staging-token':token,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:clientId,redirect_uri:callback,code:returned.searchParams.get('code'),code_verifier:verifier})});
  assert.equal(exchange.status,200);
  const {id_token}=await exchange.json();const metadata=await(await context.request.get(`${preview}/api/auth/.well-known/openid-configuration`,{maxRedirects:0})).json();
  assert.equal(new URL(metadata.jwks_uri).origin,preview);assert.equal(metadata.issuer,`${preview}/api/auth`);const keys=await(await context.request.get(metadata.jwks_uri,{maxRedirects:0})).json();const {payload}=await jwtVerify(id_token,createLocalJWKSet(keys),{issuer:metadata.issuer,audience:clientId});
  assert.equal(payload.nonce,nonce);assert.equal(payload.acr,'urn:raymond-gray:auth:mfa');assert.ok(payload.amr?.includes('mfa'));
  console.log('Hook-seeded synthetic OAuth and signed MFA token passed');
  phase('passkey registration');
  await page.goto(`${preview}/account?returnTo=%2Faccount`);await page.locator('#passkey-add-form').waitFor({state:'visible',timeout:15000});
  await page.locator('#passkey-name').fill('Synthetic hook review passkey');await page.getByRole('button',{name:'Add a passkey'}).click();
  await page.waitForFunction(()=>document.querySelector('#passkey-list')?.textContent.includes('Synthetic hook review passkey'),null,{timeout:20000});
  const credentials=await cdp.send('WebAuthn.getCredentials',{authenticatorId});assert.equal(credentials.credentials.length,1);assert.equal(credentials.credentials[0].isResidentCredential,true);
  phase('identity audit and portal');
  assert.equal(await admin(),200);
  assert.equal((await context.request.get(`${preview}/api/auth/managed/admin/users/${userId}/subject`,{maxRedirects:0})).status(),400);
  const subject=await context.request.get(`${preview}/api/auth/managed/admin/users/${userId}/subject?purpose=synthetic%20acceptance`,{maxRedirects:0});assert.equal(subject.status(),200);assert.equal((await subject.json()).subject,userId);
  await page.goto(`${preview}/admin`,{waitUntil:'domcontentloaded'});await page.locator('.sidebar-brand img').waitFor({state:'visible',timeout:15000});
  for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
    await page.setViewportSize(viewport);await page.locator('[data-tab-target=realms]').click();
    const ok=await page.evaluate(()=>document.querySelector('.sidebar-brand img').naturalWidth>0&&document.querySelector('[data-tab-target=realms]').classList.contains('active')&&document.documentElement.scrollWidth<=innerWidth);assert.ok(ok);
  }
  phase('account sign-out while real passkey list pending');
  // Hold the real same-origin list request (not a substitute response). The fixed
  // visible control must emit exactly one normal sign-out POST before it resolves.
  let releaseList,pendingList=false,signoutPosts=0;
  const listGate=new Promise(resolve=>{releaseList=resolve;});
  page.on('request',r=>{if(new URL(r.url()).origin===preview&&new URL(r.url()).pathname==='/api/auth/sign-out'&&r.method()==='POST')signoutPosts++;});
  const listPath=`${preview}/api/auth/passkey/list-user-passkeys`;
  await context.route(listPath,async route=>{pendingList=true;await listGate;await route.continue().catch(()=>{});});
  try {
    await page.getByRole('link',{name:'Account security'}).click();
    await page.waitForURL(url=>url.pathname==='/account'&&url.searchParams.get('returnTo')==='/account',{timeout:15000});
    await page.locator('#sign-out').waitFor({state:'visible',timeout:15000});
    for(let i=0;i<120&&!pendingList;i++)await new Promise(resolve=>setTimeout(resolve,50));
    assert.equal(pendingList,true);
    await page.locator('#sign-out').click();
    await page.waitForURL(url=>url.pathname==='/sign-in',{timeout:15000});
    assert.equal(signoutPosts,1);
    console.log('Hosted sign-out while real passkey list pending: one POST, sign-in navigation.');
  } finally {releaseList();await context.unroute(listPath);}
  phase('verify signed-out session');
  assert.equal(await session(),null);
  console.log('Hosted signed-out session cleared.');
  phase('passkey sign-in and actual challenge');
  await page.goto(`${preview}/sign-in?returnTo=%2Faccount`);
  await page.locator('#passkey-sign-in').waitFor({state:'visible',timeout:15000});
  await page.locator('#passkey-sign-in').click();
  await page.locator('#code').waitFor({state:'visible',timeout:15000});
  assert.notEqual((await session())?.session?.twoFactorVerified,true);
  assert.equal(await admin(),403);
  console.log('Hosted passkey challenged for MFA; protected admin denied.');
  phase('incorrect MFA factor denied');
  const current=await otp();await page.locator('#code').fill(current==='000000'?'111111':'000000');
  const [invalid]=await Promise.all([page.waitForResponse(r=>['/api/auth/managed/step-up','/api/auth/two-factor/verify-totp'].includes(new URL(r.url()).pathname),{timeout:15000}),page.locator('#verify button[type=submit]').click()]);
  console.log(JSON.stringify({check:'incorrect MFA',status:invalid.status()}));
  assert.ok(invalid.status()>=400);assert.equal(await admin(),403);
  await new Promise(resolve=>setTimeout(resolve,Math.max(1000,31000-Date.now()%30000)));
  phase('correct fresh MFA accepted');
  await page.locator('#code').fill(await otp());
  const [valid]=await Promise.all([page.waitForResponse(r=>['/api/auth/managed/step-up','/api/auth/two-factor/verify-totp'].includes(new URL(r.url()).pathname),{timeout:15000}),page.locator('#verify button[type=submit]').click()]);
  console.log(JSON.stringify({check:'correct fresh MFA',status:valid.status()}));
  assert.ok(valid.ok());await page.waitForURL(url=>['/account','/admin'].includes(url.pathname),{timeout:15000});assert.equal((await session()).session.twoFactorVerified,true);assert.equal(await admin(),200);
  assert.equal(externalRequests,0);assert.equal(errors.length,0);console.log('Actual resident passkey, additional MFA, identity audit and responsive portal passed');
  await cdp.send('WebAuthn.removeVirtualAuthenticator',{authenticatorId});await context.close();await browser.close();browser=null;

  } finally { if(browser) await browser.close(); }
}
