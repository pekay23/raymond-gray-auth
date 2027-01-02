// Protected, explicitly approved staging fixture only. Never emit URLs, cookies or codes.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import * as oidc from 'openid-client';
import {origin,callback,clientId,subject,email} from './standalone-stage-proof-guard.mjs';
const require=createRequire(new URL('../identity/beta-evaluation/package.json',import.meta.url));
const {base32}=await import(pathToFileURL(require.resolve('@better-auth/utils/base32')));
const {createOTP}=await import(pathToFileURL(require.resolve('@better-auth/utils/otp')));

// CDP intercepts each request, including redirects. The gate never leaves the exact origin.
export async function installGate(session,provider,returnUrl,gate) {
  let received;
  await session.send('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]});
  session.on('Fetch.requestPaused',async ({requestId,request})=>{
    try {
      const url=new URL(request.url);
      if(url.origin===new URL(returnUrl).origin && url.pathname===new URL(returnUrl).pathname) {
        if(received) { await session.send('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'}); return; }
        received=url;
        await session.send('Fetch.fulfillRequest',{requestId,responseCode:200,
          responseHeaders:[{name:'content-type',value:'text/plain'},{name:'cache-control',value:'no-store'}],
          body:Buffer.from('Synthetic callback received').toString('base64')});
      } else if(url.origin===provider) {
        const headers=Object.entries(request.headers).filter(([name])=>!['x-rg-staging-token','x-rg-standalone-proof-token'].includes(name.toLowerCase()))
          .map(([name,value])=>({name,value:String(value)}));
        headers.push({name:'x-rg-standalone-proof-token',value:gate});
        await session.send('Fetch.continueRequest',{requestId,headers});
      } else if(['data:','blob:'].includes(url.protocol)) await session.send('Fetch.continueRequest',{requestId});
      else await session.send('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'});
    } catch {
      await session.send('Fetch.failRequest',{requestId,errorReason:'Failed'}).catch(()=>{});
    }
  });
  return ()=>received;
}
export async function proveStandalone({gate,password}) {
  assert.ok(gate && password);
  let otp, browser, phase='browser', lastCodePeriod=-1;
  const contexts=[];
  try {
    browser=await chromium.launch({headless:true});
    async function pageFor() {
      const context=await browser.newContext({serviceWorkers:'block'});
      contexts.push(context);
      const page=await context.newPage();
      const cdp=await context.newCDPSession(page);
      const received=await installGate(cdp,origin,callback,gate);
      return {context,page,received};
    }
    async function passwordLogin(page) {
      await page.locator('#email').fill(email);
      await page.locator('#password').fill(password);
      await page.locator('#login button[type=submit]').click();
    }
    async function verifyTotp(page) {
      await page.locator('#code').waitFor({state:'visible',timeout:30000});
      const period=Math.floor(Date.now()/30000);
      if(period===lastCodePeriod) await page.waitForTimeout(30000-Date.now()%30000+250);
      lastCodePeriod=Math.floor(Date.now()/30000);
      await page.locator('#code').fill(await otp.totp());
      await page.locator('#verify button[type=submit]').click();
    }
    async function status(page) {
      return page.evaluate(async ()=>{
        const r=await fetch('/api/auth/get-session'); if(!r.ok) return null;
        const s=await r.json();
        return {id:s?.user?.id,enrolled:s?.user?.twoFactorEnabled,verified:s?.session?.twoFactorVerified,at:s?.session?.twoFactorVerifiedAt};
      });
    }
    async function signOut(page) {
      if(new URL(page.url()).origin!==origin || new URL(page.url()).pathname!=='/account')
        await page.goto(`${origin}/account`,{waitUntil:'domcontentloaded'});
      const signedOut=await page.evaluate(async ()=>{
        const out=await fetch('/api/auth/sign-out',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
        const session=await fetch('/api/auth/get-session');
        return out.ok && session.ok && (await session.json())===null;
      });
      assert.ok(signedOut);
    }
    phase='ordinary-password';
    const ordinary=await pageFor();
    const navigations=[];
    ordinary.page.on('framenavigated',frame=>{if(frame===ordinary.page.mainFrame()) navigations.push(new URL(frame.url()).pathname);});
    await ordinary.page.goto(`${origin}/`,{waitUntil:'domcontentloaded'});
    await passwordLogin(ordinary.page);
    await ordinary.page.waitForURL(url=>url.origin===origin && url.pathname==='/account',{timeout:30000});
    const basic=await status(ordinary.page);
    assert.equal(basic?.id,subject);assert.equal(basic.enrolled,false);assert.notEqual(basic.verified,true);
    assert.ok(!navigations.includes('/mfa'));
    const denied=await ordinary.page.evaluate(async ()=>{
      const r=await fetch('/api/auth/managed/admin/overview');return r.status;
    });
    assert.equal(denied,403);
    await signOut(ordinary.page);

    phase='oidc-discovery';
    const gateFetch=async(input,init={})=>{
      const request=new Request(input,init);
      if(new URL(request.url).origin!==origin) throw Error('Unexpected provider');
      const headers=new Headers(request.headers);headers.set('x-rg-standalone-proof-token',gate);
      return fetch(new Request(request,{headers,redirect:'error'}));
    };
    const config=await oidc.discovery(new URL(`${origin}/api/auth`),clientId,undefined,oidc.None(),{[oidc.customFetch]:gateFetch});
    assert.equal(config.serverMetadata().issuer,`${origin}/api/auth`);
    oidc.enableNonRepudiationChecks(config);
    async function oidcFlow(essential) {
      const instance=await pageFor();
      const verifier=oidc.randomPKCECodeVerifier(), state=oidc.randomState(), nonce=oidc.randomNonce();
      const authorize=oidc.buildAuthorizationUrl(config,{redirect_uri:callback,scope:'openid',state,nonce,
        code_challenge:await oidc.calculatePKCECodeChallenge(verifier),code_challenge_method:'S256',
        ...(essential ? {acr_values:'urn:raymond-gray:auth:mfa',max_age:'300',prompt:'login',
          claims:JSON.stringify({id_token:{acr:{essential:true,values:['urn:raymond-gray:auth:mfa']}}})} : {})});
      await instance.page.goto(authorize.href,{waitUntil:'domcontentloaded'});
      await passwordLogin(instance.page);
      if(essential) {
        await instance.page.locator('#enroll').waitFor({state:'visible',timeout:30000});
        assert.equal(await instance.page.locator('#verify').isVisible(),false);
        await instance.page.locator('#enroll-password').fill(password);
        await instance.page.locator('#enroll button[type=submit]').click();
        await instance.page.locator('#setup').waitFor({state:'visible',timeout:30000});
        const key=await instance.page.locator('#setup-key').innerText();
        otp=createOTP(new TextDecoder().decode(base32.decode(key)));
        lastCodePeriod=Math.floor(Date.now()/30000);
        await instance.page.locator('#setup-code').fill(await otp.totp());
        await instance.page.locator('#confirm button[type=submit]').click();
        await instance.page.locator('#backup-codes-saved').check();
        await instance.page.locator('#finish-enrollment').click();
        if(await instance.page.locator('#verify').isVisible()) await verifyTotp(instance.page);
      }
      const accept=instance.page.locator('#accept');
      for(let i=0;i<150 && !instance.received();i++) {
        if(await accept.isVisible()) { await accept.click();break; }
        await instance.page.waitForTimeout(200);
      }
      await instance.page.waitForURL(url=>url.origin===new URL(callback).origin && url.pathname===new URL(callback).pathname,{timeout:30000});
      const returned=instance.received();assert.ok(returned);
      const tokens=await oidc.authorizationCodeGrant(config,returned,{expectedState:state,expectedNonce:nonce,pkceCodeVerifier:verifier,idTokenExpected:true});
      const claims=tokens.claims();assert.equal(claims?.iss,`${origin}/api/auth`);assert.equal(claims?.sub,subject);
      assert.equal(claims?.acr,essential?'urn:raymond-gray:auth:mfa':'0');
      assert.equal(Boolean(claims?.amr?.includes('mfa')),essential);
      await signOut(instance.page);
    }
    phase='ordinary-oidc';await oidcFlow(false);
    phase='essential-oidc-enrollment';await oidcFlow(true);
    phase='enrolled-standalone';
    const first=await pageFor();
    await first.page.goto(`${origin}/`,{waitUntil:'domcontentloaded'});
    await passwordLogin(first.page);
    await verifyTotp(first.page);
    await first.page.waitForURL(url=>url.origin===origin && url.pathname==='/account',{timeout:30000});
    const verified=await status(first.page);
    assert.equal(verified?.id,subject);assert.equal(verified.verified,true);
    const age=Date.now()-Date.parse(verified.at);
    assert.ok(Number.isFinite(age) && age>=-30000 && age<600000);
    phase='admin-navigation';
    const second=await pageFor();
    await second.page.goto(`${origin}/sign-in?returnTo=%2Fadmin`,{waitUntil:'domcontentloaded'});
    await passwordLogin(second.page);await verifyTotp(second.page);
    await second.page.waitForURL(url=>url.origin===origin && url.pathname==='/admin',{timeout:30000});
    await second.page.locator('#console').waitFor({state:'visible',timeout:30000});
    const allowed=await second.page.evaluate(async ()=>{const r=await fetch('/api/auth/managed/admin/eligibility');return r.ok && (await r.json()).eligible===true;});
    assert.ok(allowed);
    phase='unsafe-return';
    const third=await pageFor();
    await third.page.goto(`${origin}/sign-in?returnTo=https%3A%2F%2Fexample.test`,{waitUntil:'domcontentloaded'});
    await passwordLogin(third.page);await verifyTotp(third.page);
    await third.page.waitForURL(url=>url.origin===origin && url.pathname==='/account',{timeout:30000});
    phase='signout';
    for(const context of contexts) await signOut(context.pages()[0]);
  } catch { throw Error(`Synthetic browser proof failed at ${phase}`); }
  finally {
    // Best effort cleanup is limited to the synthetic sessions created by this run.
    for(const context of contexts) {
      for(const page of context.pages()) {
        try {
          if(new URL(page.url()).origin!==origin) await page.goto(`${origin}/account`,{timeout:5000,waitUntil:'domcontentloaded'});
          await page.evaluate(async ()=>{await fetch('/api/auth/sign-out',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});});
        } catch { /* Browser may already be closed. */ }
      }
    }
    if(browser) await browser.close();
  }
}
