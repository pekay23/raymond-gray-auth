import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {chromium} from 'playwright';
import {PGlite} from '@electric-sql/pglite';
import {PGLiteSocketServer} from '@electric-sql/pglite-socket';
import {base32} from '@better-auth/utils/base32';
import {createOTP} from '@better-auth/utils/otp';
import {createEvaluationAuth} from './auth.mjs';
import {createManagedHandler} from './handler.mjs';
import {syntheticStepUpSchema} from './step-up.mjs';
import {sharedAssets} from './asset-manifest.mjs';
import {realmAccessAllowed,acceptPendingInvitation} from './control-plane.mjs';

test('ordinary password login and enrolled MFA use the appropriate browser state', {timeout:120000}, async ()=>{
  const directory=await mkdtemp('/tmp/rg-password-first-');
  const db=await PGlite.create();
  const socket=new PGLiteSocketServer({db,path:join(directory,'.s.PGSQL.5432')});
  const url=new URL('postgresql://synthetic:synthetic@127.0.0.1/identity_evaluation');
  url.searchParams.set('host',directory);
  let origin,service,handler,browser,started=false;
  const server=createServer(async (incoming,outgoing)=>{
    try {
      if(!origin || incoming.headers.host!==new URL(origin).host) return outgoing.writeHead(400).end();
      const target=new URL(incoming.url,origin);
      if(incoming.method==='GET' && ['/','/sign-in','/mfa','/account','/admin','/consent','/auth-error'].includes(target.pathname)) {
        if(target.pathname==='/') return outgoing.writeHead(302,{location:'/sign-in'}).end();
        outgoing.setHeader('content-type','text/html; charset=utf-8');
        return outgoing.end(await readFile(new URL(target.pathname==='/admin'?'./web/admin.html':'./web/index.html',import.meta.url)));
      }
      if(incoming.method==='GET' && sharedAssets.has(target.pathname)) {
        const [path,type]=sharedAssets.get(target.pathname);
        const name=path.split('/').at(-1);
        const source=['admin.js','sign-in.js','portal.js','auth-shell.css'].includes(name)?`web/client/${name}`:path;
        outgoing.setHeader('content-type',type);return outgoing.end(await readFile(new URL(source,import.meta.url)));
      }
      if(!target.pathname.startsWith('/api/auth/')) return outgoing.writeHead(404).end();
      const chunks=[];for await(const chunk of incoming) chunks.push(chunk);
      const body=Buffer.concat(chunks);
      const response=await handler(new Request(target,{method:incoming.method,headers:incoming.headers,...(body.length?{body}:{})}));
      outgoing.statusCode=response.status;
      for(const [key,value] of response.headers) if(key!=='set-cookie') outgoing.setHeader(key,value);
      const cookies=response.headers.getSetCookie();if(cookies.length) outgoing.setHeader('set-cookie',cookies);
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {outgoing.writeHead(500).end();}
  });
  try {
    await socket.start();started=true;
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    origin=`http://localhost:${server.address().port}`;
    service=createEvaluationAuth({IDENTITY_EVALUATION_ORIGIN:origin,IDENTITY_EVALUATION_DATABASE_URL:url.href},{requireMfa:true});
    handler=createManagedHandler({auth:service.auth,pool:service.pool,origin,availablePasskeys:true,ownerEmail:'admin@example.test',digestKey:'synthetic-browser-only-digest'});
    const ctx=await service.auth.$context;await ctx.runMigrations();
    await service.pool.query(syntheticStepUpSchema);
    await db.exec('CREATE ROLE raymond_auth_managed_runtime');
    for (const migration of ['001_auth_step_up_attempts','002_identity_control_plane','003_audit_lookup_purpose','004_client_operations','005_oauth_provider_fields','006_central_identity_suspension','007_durable_auth_rate_limit']) {
      await service.pool.query(await readFile(new URL(`./migrations/${migration}.sql`,import.meta.url),'utf8'));
    }
    const password='synthetic-password-first-only';
    const create=async email=>{
      const user=await ctx.internalAdapter.createUser({name:'Synthetic',email,emailVerified:true});
      await ctx.internalAdapter.createAccount({userId:user.id,providerId:'credential',accountId:user.id,password:await ctx.password.hash(password)});
      return user;
    };
    const ordinary=await create('ordinary@example.test'), enrolled=await create('enrolled@example.test'), admin=await create('admin@example.test');
    const unverified=await ctx.internalAdapter.createUser({name:'Synthetic unverified',email:'unverified@example.test',emailVerified:false});
    await ctx.adapter.create({model:'oauthClient',data:{clientId:'synthetic-policy-client',redirectUris:['https://portal.example.test/callback'],
      tokenEndpointAuthMethod:'none',applicationType:'native',grantTypes:['authorization_code'],responseTypes:['code'],
      scopes:['openid'],requirePKCE:true,skipConsent:false,name:'Synthetic policy client'}});
    await service.pool.query('insert into "managedRealm" (id,slug,name,"createdBy") values ($1,$2,$3,$4)', ['policy-realm','policy-realm','Synthetic',admin.id]);
    await service.pool.query('insert into "managedRealmClient" ("realmId","clientId","createdBy") values ($1,$2,$3)', ['policy-realm','synthetic-policy-client',admin.id]);
    await service.pool.query('insert into "managedRealmMembership" ("realmId","userId","createdBy") values ($1,$2,$3)', ['policy-realm',unverified.id,admin.id]);
    const allowed=userId=>realmAccessAllowed({pool:service.pool,clientId:'synthetic-policy-client',userId});
    assert.equal(await allowed(unverified.id),false);
    assert.equal(await allowed(ordinary.id),false);
    await service.pool.query('insert into "managedIdentityInvitation" (id,email,name,"invitedBy","expiresAt") values ($1,$2,$3,$4,now()+$5::interval)', ['policy-invite',ordinary.email,'Synthetic',admin.id,'1 hour']);
    await service.pool.query('insert into "managedInvitationRealm" ("invitationId","realmId") values ($1,$2)', ['policy-invite','policy-realm']);
    assert.equal(await acceptPendingInvitation(service.pool,unverified.id),false);
    assert.equal(await acceptPendingInvitation(service.pool,ordinary.id),true);
    assert.equal(await allowed(ordinary.id),true);
    await service.pool.query('update "managedRealmMembership" set status=$1 where "userId"=$2', ['suspended',ordinary.id]);
    assert.equal(await allowed(ordinary.id),false);
    const post=(path,body,cookie='')=>handler(new Request(`${origin}/api/auth/${path}`,{
      method:'POST',headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify(body),
    }));
    const cookies=r=>r.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
    assert.ok((await post('sign-up/email',{name:'Synthetic',email:'unknown@example.test',password})).status>=400);
    const initial=await post('sign-in/email',{email:enrolled.email,password});
    const setup=await post('two-factor/enable',{password},cookies(initial));
    const secret=new TextDecoder().decode(base32.decode(new URL((await setup.json()).totpURI).searchParams.get('secret')));
    const otp=createOTP(secret);
    assert.equal((await post('two-factor/verify-totp',{code:await otp.totp()},cookies(initial))).status,200);
    const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:undefined});
    const page=await browser.newPage({viewport:{width:390,height:844}});
    const requests=[],navigations=[];
    let beforeNavigation=null;
    page.on('request',r=>{const u=new URL(r.url());if(u.origin===origin)requests.push(u.pathname);});
    page.on('framenavigated',f=>{if(f===page.mainFrame()){navigations.push(new URL(f.url()).pathname); if(beforeNavigation===null) beforeNavigation=[...requests];}});
    await page.addInitScript(() => {
      const watch = () => {
        const verify = document.querySelector('#verify');
        const heading = document.querySelector('#heading')?.textContent;
        if (verify && !verify.hidden || heading === 'Verify your identity' || heading === 'Set up your authenticator')
          sessionStorage.setItem('test-factor-screen', 'seen');
      };
      new MutationObserver(watch).observe(document, {subtree:true, childList:true, attributes:true});
    });
    await page.goto(origin);

    await page.locator('#email').fill(ordinary.email);await page.locator('#password').fill(password);
    requests.length=0;navigations.length=0;beforeNavigation=null;
    const start=performance.now();
    await page.locator('#login button[type=submit]').click();
    await page.waitForFunction(()=>location.pathname==='/account' || !document.querySelector('#enroll')?.hidden);
    const result={requests:requests.length,beforeNavigation,authCalls:requests.filter(p=>p.startsWith('/api/auth/')),navigations:[...navigations],elapsedMs:Math.round(performance.now()-start)};
    console.log('Synthetic browser login measurement',JSON.stringify(result));
    assert.equal(new URL(page.url()).pathname,'/account');
    assert.ok(!navigations.includes('/mfa'));
    assert.equal(await page.locator('#verify').isVisible(),false);
    assert.equal(await page.locator('#enroll').isVisible(),false);
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('test-factor-screen')),null);
    // A slow session check on the legacy MFA landing never flashes a code form.
    await page.route('**/api/auth/get-session', async route => {
      await new Promise(resolve=>setTimeout(resolve,200)); await route.continue();
    }, {times:1});
    await page.goto(`${origin}/mfa?returnTo=%2Faccount`);
    await page.waitForURL(u=>u.pathname==='/account');
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('test-factor-screen')),null);
    // Desktop keyboard submission follows the same ordinary path.
    const desktop=await browser.newPage({viewport:{width:1440,height:900}});
    await desktop.goto(`${origin}/sign-in?returnTo=%2Faccount`);
    await desktop.locator('#email').fill(ordinary.email);await desktop.locator('#password').fill(password);
    await desktop.locator('#login button[type=submit]').focus();await desktop.keyboard.press('Enter');
    await desktop.waitForURL(u=>u.pathname==='/account');
    const cdp=await desktop.context().newCDPSession(desktop);
    await cdp.send('WebAuthn.enable',{enableUI:false});
    await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',ctap2Version:'ctap2_1',transport:'internal',
      hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
    await desktop.goto(`${origin}/account#methods`);
    await desktop.locator('#passkey-name').fill('Synthetic device');
    await desktop.getByRole('button',{name:'Add a passkey'}).click();
    await desktop.locator('#passkey-list').getByText('Synthetic device').waitFor();
    await desktop.context().clearCookies();
    await desktop.goto(`${origin}/sign-in`);
    await desktop.locator('#passkey-sign-in').click();
    await desktop.waitForURL(u=>u.pathname==='/account');
    await desktop.close();
    // A non-administrator must not be forced to enroll to visit the console.
    await page.goto(`${origin}/admin`);
    await page.getByText('This account is not authorized for identity administration.').waitFor();
    assert.equal(new URL(page.url()).pathname,'/admin');
    await page.context().clearCookies();
    await page.goto(`${origin}/mfa`);
    await page.waitForURL('**/sign-in');
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('test-factor-screen')),null);
    // Wrong password stays on sign-in without exposing a factor screen.
    await page.locator('#email').fill(ordinary.email);await page.locator('#password').fill('wrong-synthetic-password');
    await page.locator('#login button[type=submit]').click();
    await page.locator('#message').waitFor();
    assert.equal(new URL(page.url()).pathname,'/sign-in');
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('test-factor-screen')),null);
    await page.goto(`${origin}/sign-in`);
    await page.locator('#email').fill(enrolled.email);await page.locator('#password').fill(password);
    await page.locator('#login button[type=submit]').click();
    await page.locator('#verify #code').waitFor({state:'visible'});
    await page.locator('#code').fill(await otp.totp());
    await page.locator('#verify button[type=submit]').click();
    await page.waitForURL(u=>u.pathname==='/account');
    // A privileged account may sign in normally, but its console requires
    // contextual enrollment and fresh MFA before granting access.
    await page.goto(`${origin}/sign-in?returnTo=%2Fadmin`);
    await page.locator('#email').fill(admin.email);await page.locator('#password').fill(password);
    await page.locator('#login button[type=submit]').click();
    await page.locator('#enroll').waitFor({state:'visible'});
    assert.equal(await page.locator('#verify').isVisible(),false);
    const denied=await page.evaluate(async()=> (await fetch('/api/auth/managed/admin/overview')).status);
    assert.equal(denied,403);
    await page.locator('#enroll-password').fill(password);
    await page.locator('#enroll button[type=submit]').click();
    await page.locator('#setup').waitFor({state:'visible'});
    const adminSecret=await page.locator('#setup-key').textContent();
    const adminOtp=createOTP(new TextDecoder().decode(base32.decode(adminSecret)));
    await page.locator('#setup-code').fill(await adminOtp.totp());
    await page.locator('#confirm button[type=submit]').click();
    await page.locator('#backup-codes').waitFor({state:'visible'});
    await page.locator('#backup-codes-saved').check();
    await page.locator('#finish-enrollment').click();
    await page.waitForFunction(()=>!document.querySelector('#verify')?.hidden || location.pathname==='/admin');
    if (await page.locator('#verify').isVisible()) {
      await page.locator('#code').fill(await adminOtp.totp());
      await page.locator('#verify button[type=submit]').click();
    }
    await page.waitForURL(u=>u.pathname==='/admin');
    await page.locator('#console').waitFor({state:'visible'});
  } finally {
    if(browser) await browser.close();
    if(server.listening) await new Promise(r=>server.close(r));
    if(service) await service.close();
    if(started) await socket.stop();
    await db.close();await rm(directory,{recursive:true,force:true});
  }
});
