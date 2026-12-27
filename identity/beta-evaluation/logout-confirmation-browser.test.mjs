import {allowVmmsLogoutConfirmationRedirect} from './logout-confirmation-csp.mjs';
import { test } from 'node:test';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
test('Chrome follows the VMMS confirmation redirect with the scoped policy', {timeout: 15000}, async () => {
  const browser=await chromium.launch({...(process.env.CHROME_EXECUTABLE_PATH?{executablePath:process.env.CHROME_EXECUTABLE_PATH}:{}),headless:true,args:['--host-resolver-rules=MAP vmms.raymond-gray.org ~NOTFOUND, MAP auth.raymond-gray.org ~NOTFOUND']});
  const callback='https://vmms.raymond-gray.org/api/v1/auth/oidc/logout/callback';
  try {
    for(const fixed of [false,true]){
      const page=await browser.newPage();let violation=false,posts=0;
      page.on('console',m=>{if(m.text().includes('form-action'))violation=true;});
      await page.route('**/*',async route=>{
        const req=route.request(), url=new URL(req.url());
        if(url.origin==='https://vmms.raymond-gray.org')return route.fulfill({status:200,contentType:'text/html',body:'Signed out'});
        if(url.origin!=='https://auth.raymond-gray.org')return route.abort();
        if(req.method()==='POST'){posts++;return route.fulfill({status:303,headers:{location:callback}});}
        let res=new Response('<form method="post" action="/api/auth/oauth2/end-session/confirm"><button>Confirm logout</button></form>',{headers:{'content-type':'text/html','content-security-policy':'default-src \'self\'; form-action \'self\'; base-uri \'none\''}});
        if(fixed)res=allowVmmsLogoutConfirmationRedirect(new Request(req.url()),res);
        return route.fulfill({status:200,headers:Object.fromEntries(res.headers),body:await res.text()});
      });
      await page.goto(`https://auth.raymond-gray.org/api/auth/oauth2/end-session?client_id=synthetic&post_logout_redirect_uri=${encodeURIComponent(callback)}`);
      const targetRequest=page.waitForRequest(r=>r.url()===callback,{timeout:2000}).then(()=>true,()=>false);
      await page.getByRole('button',{name:'Confirm logout'}).click({noWaitAfter:true});
      const redirected=await targetRequest;

      assert.equal(posts,1);assert.equal(redirected,fixed);if(!fixed)assert.equal(violation,true);
      await page.close();
    }
  }finally{await browser.close();}
});
