// Protected CI only. Credentials stay in the calling seed process's memory.
// No traces, screenshots, request logs, or credential-bearing artifacts.
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {installAuthStagingGate,authStagingOrigin} from './ui-proof-browser-gate.mjs';
const require=createRequire(new URL('../identity/beta-evaluation/package.json',import.meta.url));
const {base32}=require('@better-auth/utils/base32');
const {createOTP}=require('@better-auth/utils/otp');
const {chromium}=createRequire(new URL('../package.json',import.meta.url))('playwright');
const uiOrigin='https://raymond-gray-vmms-ui-proof-stage.workers.dev';
const siteId='c02b4b5b-8b6f-4a31-8c09-1c81a9b90012';
const targetStaffId='c02b4b5b-8b6f-4a31-8c09-1c81a9b90013';
const adminStaffId='c02b4b5b-8b6f-4a31-8c09-1c81a9b90014';
const ids=['rg-vmms-ui-proof-admin-20261231','rg-vmms-ui-proof-switch-20261231'];
function check(value){if(!value)throw Error('proof assertion failed');}
function validAccount(account,id){
  return account?.id===id && /^[a-z0-9._-]+@example\.test$/.test(account.email) &&
    typeof account.password==='string' && account.password.length>=24;
}
async function authPost(context,gate,path,body){
  const res=await context.request.post(`${authStagingOrigin}/api/auth/${path}`,{
    headers:{origin:authStagingOrigin,'x-rg-staging-token':gate},data:body,maxRedirects:0});
  check(res.ok());return res.json();
}
async function authSession(context,gate,id){
  const res=await context.request.get(`${authStagingOrigin}/api/auth/get-session`,{
    headers:{'x-rg-staging-token':gate},maxRedirects:0});
  check(res.ok());const session=await res.json();
  check(session?.user?.id===id && session?.session?.twoFactorVerified===true &&
    Date.now()-new Date(session.session.twoFactorVerifiedAt).getTime()<600000);
}
async function enroll(context,gate,account){
  // Seed identities must be new and have no existing MFA. Enrollment is
  // followed by sign-out so the actual browser sign-in exercises fresh MFA.
  await authPost(context,gate,'sign-in/email',{email:account.email,password:account.password});
  const response=await context.request.get(`${authStagingOrigin}/api/auth/get-session`,{
    headers:{'x-rg-staging-token':gate},maxRedirects:0});
  check(response.ok());const session=await response.json();
  check(session?.user?.id===account.id && !session.user.twoFactorEnabled);
  const setup=await authPost(context,gate,'two-factor/enable',{password:account.password});
  const otp=createOTP(base32.decode(new URL(setup.totpURI).searchParams.get('secret')));
  const last=await otp.totp();
  await authPost(context,gate,'two-factor/verify-totp',{code:last});
  await authPost(context,gate,'sign-out',{});
  await context.clearCookies();
  return {otp,last};
}
async function freshCode(state){
  let code=await state.otp.totp();
  for(let n=0;code===state.last&&n<35;n++){await delay(1000);code=await state.otp.totp();}
  check(code!==state.last);state.last=code;return code;
}
async function adminLogin(context,gate,account,otp){
  const login=await authPost(context,gate,'sign-in/email',{email:account.email,password:account.password});
  check(login.twoFactorRedirect===true);
  await authPost(context,gate,'two-factor/verify-totp',{code:await freshCode(otp)});
  await authSession(context,gate,account.id);
}
async function membership(context,gate,userId,action){
  check(ids.includes(userId)&&['grant','revoke'].includes(action));
  const capabilities=await context.request.get(`${authStagingOrigin}/api/auth/managed/capabilities`,{
    headers:{'x-rg-staging-token':gate},maxRedirects:0});
  check(capabilities.ok());const {csrfToken}=await capabilities.json();check(typeof csrfToken==='string');
  const response=await context.request.post(`${authStagingOrigin}/api/auth/managed/admin/memberships`,{
    headers:{origin:authStagingOrigin,'x-rg-staging-token':gate,'x-csrf-token':csrfToken},
    data:{realmId:'rg-vmms-ui-proof',userId,action},maxRedirects:0});
  check(response.ok());const result=await response.json();check(result.ok===true&&!result.warning);
}
async function makeContext(browser,gate){
  const context=await browser.newContext({serviceWorkers:'block'});
  await context.route('**/*',async route=>{
    const origin=new URL(route.request().url()).origin;
    if(origin===uiOrigin||origin===authStagingOrigin) await route.continue();
    else await route.abort();
  });
  await installAuthStagingGate(context,gate);
  return context;
}
async function signIn(context,gate,account,otp){
  const page=await context.newPage();
  await page.goto(`${uiOrigin}/?audience=staff`);
  await page.getByRole('button',{name:'Continue to secure sign-in'}).click();
  await page.waitForURL(url=>url.origin===authStagingOrigin);
  await page.locator('#email').fill(account.email);
  await page.locator('#password').fill(account.password);
  await page.locator('#login button[type=submit]').click();
  await page.locator('#code').waitFor();
  await page.locator('#code').fill(await freshCode(otp));
  await page.locator('#verify button[type=submit]').click();
  const next=await Promise.race([
    page.waitForURL(url=>url.origin===uiOrigin&&!url.pathname.startsWith('/api/'),{timeout:30000}).then(()=> 'ui'),
    page.locator('#accept').waitFor({state:'visible',timeout:30000}).then(()=> 'consent'),
  ]);
  if(next==='consent'){
    await page.locator('#accept').click();
    await page.waitForURL(url=>url.origin===uiOrigin&&!url.pathname.startsWith('/api/'));
  }
  await authSession(context,gate,account.id);
  return page;
}
async function siteSession(context){
  const response=await context.request.get(`${uiOrigin}/api/v1/session`,{maxRedirects:0});
  check(response.ok());return response.json();
}
function siteRoles(session){
  return session?.authenticated ? session.sites?.find(site=>site.id===siteId)?.roleCodes : null;
}
async function assertRoles(context,staffId,roles){
  const session=await siteSession(context);
  check(session.authenticated&&session.user.id===staffId);
  const actual=siteRoles(session);
  check(Array.isArray(actual)&&roles.every(role=>actual.includes(role)));
}
async function assertInvalidated(context){
  for(let n=0;n<15;n++){
    const roles=siteRoles(await siteSession(context));
    if(!roles)return;
    await delay(1000);
  }
  throw Error('stale site session remained active');
}
const requestPath=`/api/v1/sites/${siteId}/staff/account-provisioning-requests`;
const syntheticEmail='vmms-ui-proof-switch-20261231@example.test';
async function requestAndClaim(page,context,targetContext,gate,target,targetOtp){
  const list=async()=>{
    const matches=[];
    for(let page=1;page<=10;page++){
      const response=await context.request.get(`${uiOrigin}${requestPath}?page=${page}&pageSize=25&enrollment=1`,{maxRedirects:0});
      check(response.ok());const result=await response.json();
      check(Number.isInteger(result.totalPages)&&result.totalPages<=10);
      matches.push(...result.requests.filter(row=>row.email===syntheticEmail));
      if(page>=result.totalPages)return matches;
    }
    throw Error('synthetic request list exceeds proof scope');
  };
  check((await list()).length===0);
  let id,submitted=false,claimed=false;
  try{
    await page.goto(`${uiOrigin}/sites/${siteId}/staff/accounts?audience=staff`);
    await page.locator('#staff-account-name').fill('Synthetic UI switch');
    await page.locator('#staff-account-email').fill(syntheticEmail);
    await page.locator('#staff-account-access').selectOption('write-enabled');
    await page.locator('#staff-account-reason').fill('Synthetic isolated UI proof');
    submitted=true;
    const [response]=await Promise.all([
      page.waitForResponse(response=>new URL(response.url()).origin===uiOrigin &&
        new URL(response.url()).pathname===requestPath && response.request().method()==='POST'),
      page.getByRole('button',{name:'Save account request'}).click(),
    ]);
    check(response.ok());
    id=(await response.json()).id;
    check(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id));
  }finally{
    if(submitted){
      let issued=false;
      for(let n=0;n<60;n++){
        const rows=await list();check(rows.length<=1);
        if(rows.length){
          if(id)check(rows[0].id===id);else id=rows[0].id;
          if(rows[0].remoteState==='invitation_sent'&&rows[0].state==='invitation-issued'){issued=true;break;}
        }
        await delay(1000);
      }
      check(issued&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id));
      const csrf=(await context.cookies(uiOrigin)).find(c=>c.name==='vmms_csrf')?.value;
      check(csrf);
      try{
        const response=await context.request.post(`${uiOrigin}${requestPath}/${id}/synthetic-proof-inbox`,{
          headers:{origin:uiOrigin,'X-CSRFToken':decodeURIComponent(csrf)},maxRedirects:0});
        check(response.ok());const inbox=await response.json();
        check(inbox.operationId===id&&
          /^[A-Za-z0-9_-]{43}$/.test(inbox.token)&&target.email===syntheticEmail);
        const claimUrl=`${authStagingOrigin}/employee-invitations/${inbox.operationId}/claim`;
        const claim=ctx=>ctx.request.post(claimUrl,{headers:{origin:authStagingOrigin,'x-rg-staging-token':gate},
          data:{token:inbox.token,consent:true},maxRedirects:0});
        await authSession(context,gate,ids[0]);
        const wrong=await claim(context);check(wrong.status()===403);
        await adminLogin(targetContext,gate,target,targetOtp);
        try{
          const accepted=await claim(targetContext);
          check(accepted.ok()&&(await accepted.json()).state==='enrolled');
          claimed=true;
          const replay=await claim(targetContext);check(replay.status()===403);
        }finally{await authPost(targetContext,gate,'sign-out',{});}
      }finally{
        if(!claimed){
          const response=await context.request.post(`${uiOrigin}${requestPath}/${id}/synthetic-proof-cancel`,{
            headers:{origin:uiOrigin,'X-CSRFToken':decodeURIComponent(csrf)},maxRedirects:0});
          check(response.ok());const result=await response.json();
          check(result.id===id&&result.state==='cancelled');
        }
      }
    }
  }
}
export async function proveUi({gateToken,authAdmin,admin,target},env=process.env){
  check(env.GITHUB_ACTIONS==='true' && env.GITHUB_REF==='refs/heads/codex/ui-proof-auth-bridge' &&
    env.CONFIRM_UI_SHA===env.GITHUB_SHA && /^[a-f0-9]{40}$/.test(env.GITHUB_SHA||'') &&
    env.UI_PROOF_ENABLED==='synthetic-only' && env.UI_PROOF_MEMBERSHIP_APPROVED==='synthetic-only' &&
    validAccount(authAdmin,'rg-employee-pilot-admin-20261231') &&
    authAdmin.email==='employee-pilot-admin-20261231@example.test' &&
    validAccount(admin,ids[0]) && validAccount(target,ids[1]) && admin.email!==target.email);
  let browser,phase='setup',authOtp,finalTargetContext,proofComplete=false;
  const attempted=[];
  try{
    browser=await chromium.launch({headless:true});
    const ac=await makeContext(browser,gateToken),tc=await makeContext(browser,gateToken);
    const authContext=await makeContext(browser,gateToken);
    authOtp=await enroll(authContext,gateToken,authAdmin);
    const adminOtp=await enroll(ac,gateToken,admin);
    const targetOtp=await enroll(tc,gateToken,target);
    phase='explicit-realm-grants';
    const grantContext=await makeContext(browser,gateToken);
    await adminLogin(grantContext,gateToken,authAdmin,authOtp);
    for(const id of ids){
      attempted.push(id);
      await membership(grantContext,gateToken,id,'grant');
    }
    await authPost(grantContext,gateToken,'sign-out',{});
    phase='admin-sign-in';
    const ap=await signIn(ac,gateToken,admin,adminOtp);
    await assertRoles(ac,adminStaffId,['system-administrator','head-service-centre']);
    phase='synthetic-invitation-claim';
    await requestAndClaim(ap,ac,tc,gateToken,target,targetOtp);
    phase='head-appointment';
    await ap.goto(`${uiOrigin}/sites/${siteId}/staff?audience=staff`);
    await ap.locator('#workforce-person').selectOption(targetStaffId);
    await ap.locator('#workforce-role').selectOption('head-service-centre');
    await ap.locator('#workforce-reason').fill('Synthetic staging Head appointment');
    await ap.getByRole('button',{name:'Save role',exact:true}).click();
    await ap.getByRole('heading',{name:'Staging test account role'}).waitFor();
    phase='target-head-sign-in';
    await signIn(tc,gateToken,target,targetOtp);
    await assertRoles(tc,targetStaffId,['head-service-centre']);
    phase='switch-to-admin';
    const section=ap.locator('section').filter({has:ap.getByRole('heading',{name:'Staging test account role'})});
    ap.on('dialog',dialog=>dialog.accept());
    await section.getByLabel('Reason',{exact:true}).fill('Synthetic staging role switch');
    await section.getByRole('button',{name:'Switch to System Administrator'}).click();
    await section.getByRole('button',{name:'Switch to Head of Service Centre'}).waitFor();
    await assertInvalidated(tc);
    await assertRoles(ac,adminStaffId,['system-administrator','head-service-centre']);
    phase='target-admin-fresh-sign-in';
    const tc2=await makeContext(browser,gateToken);
    await signIn(tc2,gateToken,target,targetOtp);
    await assertRoles(tc2,targetStaffId,['system-administrator']);
    phase='switch-back';
    await section.getByLabel('Reason',{exact:true}).fill('Synthetic staging role restoration');
    await section.getByRole('button',{name:'Switch to Head of Service Centre'}).click();
    await section.getByRole('button',{name:'Switch to System Administrator'}).waitFor();
    await assertInvalidated(tc2);
    const tc3=await makeContext(browser,gateToken);
    finalTargetContext=tc3;
    await signIn(tc3,gateToken,target,targetOtp);
    await assertRoles(tc3,targetStaffId,['head-service-centre']);
    await assertRoles(ac,adminStaffId,['system-administrator','head-service-centre']);
    proofComplete=true;
    return {invitationClaimed:true,wrongSubjectDenied:true,replayDenied:true,appointment:true,roleSwitch:true,staleSessionsDenied:true,independentSessionPreserved:true};
  }catch{throw Error(`Protected UI proof failed at ${phase}.`);}
  finally{
    let cleanupFailed=false;
    if(attempted.length&&browser){
      try{
        const cleanup=await makeContext(browser,gateToken);
        await adminLogin(cleanup,gateToken,authAdmin,authOtp);
        for(const id of [...attempted].reverse()){
          try{await membership(cleanup,gateToken,id,'revoke');}catch{cleanupFailed=true;}
        }
        if(proofComplete){
          await authSession(finalTargetContext,gateToken,target.id);
          await assertInvalidated(finalTargetContext);
        }
        await authPost(cleanup,gateToken,'sign-out',{});
      }catch{cleanupFailed=true;}
    }
    await browser?.close();
    if(cleanupFailed) throw Error('Protected UI membership cleanup requires operator review.');
  }
}
