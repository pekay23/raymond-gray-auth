// Protected CI only. The caller supplies a real, fresh synthetic MFA session cookie.
// Requires openid-client 6.8.9 and openssl. Never prints credentials, codes, or tokens.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createServer,request as httpsRequest} from 'node:https';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import * as oidc from 'openid-client';

const origin='https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
const issuer=`${origin}/api/auth`;
const clientId='rg-vmms-employee-pilot-oidc-v1';
const callback='https://localhost:18443/api/v1/auth/oidc/callback';
const logoutCallback='https://localhost:18443/api/v1/auth/oidc/logout/callback';
const random=()=>randomBytes(32).toString('base64url');

export async function proveEmployeeOidc({cookie,gateToken,expectedSubject}){
  assert.ok(cookie&&gateToken&&expectedSubject,'Protected synthetic session required');
  let phase='discovery';
  try {
    const gateFetch=async(input,init={})=>{
      const req=new Request(input,init);
      assert.equal(new URL(req.url).origin,origin,'Unexpected provider origin');
      const headers=new Headers(req.headers);headers.set('x-rg-staging-token',gateToken);
      return fetch(new Request(req,{headers,redirect:'manual'}));
    };
    const config=await oidc.discovery(new URL(issuer),clientId,undefined,oidc.None(),{[oidc.customFetch]:gateFetch});
    assert.equal(config.serverMetadata().issuer,issuer);
    oidc.enableNonRepudiationChecks(config);
    const verifier=oidc.randomPKCECodeVerifier(),state=oidc.randomState(),nonce=oidc.randomNonce();
    phase='authorization-build';
    const authorize=oidc.buildAuthorizationUrl(config,{
      redirect_uri:callback,response_type:'code',scope:'openid',state,nonce,
      code_challenge:await oidc.calculatePKCECodeChallenge(verifier),code_challenge_method:'S256',
      acr_values:'urn:raymond-gray:auth:mfa',max_age:'300'
    });
    const browser=async(url,init={})=>{
      const u=new URL(url);assert.equal(u.origin,origin);
      const headers=new Headers(init.headers);headers.set('cookie',cookie);headers.set('origin',origin);
      if (!init.method || init.method === 'GET') {
        headers.delete('origin');
        headers.set('accept','text/html');
        headers.set('sec-fetch-mode','navigate');
        headers.set('sec-fetch-dest','document');
        headers.set('sec-fetch-site','none');
        headers.set('x-rg-staging-token',gateToken);
        return new Promise((resolve,reject)=>{
          const request=httpsRequest(u,{method:'GET',headers:Object.fromEntries(headers)},response=>{
            const chunks=[];
            response.on('data',chunk=>chunks.push(chunk));
            response.on('end',()=>resolve(new Response(Buffer.concat(chunks),{
              status:response.statusCode,headers:response.headers,
            })));
          });
          request.on('error',reject);request.end();
        });
      }
      headers.set('accept','application/json');
      return gateFetch(u,{...init,headers});
    };
    phase='authorization-response';
    const redirectUrl=async response=>{
      if(response.status>=300&&response.status<400) return new URL(response.headers.get('location'),origin);
      if(response.status!==200) throw Error('Provider request rejected');
      const body=await response.json();
      assert.equal(body.redirect,true,'Provider did not redirect');
      assert.equal(typeof body.url,'string');
      return new URL(body.url);
    };
    const auth=await browser(authorize);
    if(auth.status>=400) phase=`authorization-http-${String(auth.status)}`;
    else if(auth.status===200) phase='authorization-body';
    let location=await redirectUrl(auth);
    if(location.origin===origin&&location.pathname==='/consent'){
      phase='consent';
      const consent=await browser(`${origin}/api/auth/oauth2/consent`,{method:'POST',
        headers:{'content-type':'application/json'},body:JSON.stringify({accept:true,oauth_query:location.search.slice(1)})});
      assert.equal(consent.status,200,'Consent rejected');
      location=new URL((await consent.json()).url);
    }
    phase='callback-location';
    assert.equal(location.origin+location.pathname,callback,'Unexpected authorization callback');
    assert.equal(location.searchParams.get('state'),state);
    assert.ok(location.searchParams.get('code'));
    const dir=await mkdtemp(join(tmpdir(),'vmms-pilot-oidc-'));
    let server,claims,logoutState,idToken;
    try{
      execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',join(dir,'key.pem'),
        '-out',join(dir,'cert.pem'),'-days','1','-subj','/CN=localhost'],{stdio:'ignore'});
      const key=await readFile(join(dir,'key.pem')),cert=await readFile(join(dir,'cert.pem'));
      server=createServer({key,cert},async(req,res)=>{
        try{
          const url=new URL(req.url,'https://localhost:18443');
          if(url.pathname===new URL(callback).pathname){
            const tokens=await oidc.authorizationCodeGrant(config,url,{expectedState:state,expectedNonce:nonce,pkceCodeVerifier:verifier});
            claims=tokens.claims();
            idToken=tokens.id_token;
            assert.ok(idToken);
            assert.equal(claims.iss,issuer);assert.equal(claims.sub,expectedSubject);
            assert.equal(claims.acr,'urn:raymond-gray:auth:mfa');
            assert.ok(claims.amr?.includes('mfa'));
          }else if(url.pathname===new URL(logoutCallback).pathname){
            assert.equal(url.searchParams.get('state'),logoutState);
          }else throw Error('Unexpected callback');
          res.writeHead(200,{'content-type':'text/plain','cache-control':'no-store'});res.end('verified');
        }catch{res.writeHead(400);res.end('rejected');}
      });
      await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(18443,'127.0.0.1',resolve);});
      const visit=url=>new Promise((resolve,reject)=>{
        const u=new URL(url);assert.equal(u.origin,'https://localhost:18443');
        const req=httpsRequest({hostname:'127.0.0.1',port:18443,servername:'localhost',path:u.pathname+u.search,
          headers:{host:'localhost:18443'},rejectUnauthorized:false},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});
        req.on('error',reject);req.end();
      });
      phase='callback-exchange';
      assert.equal(await visit(location),200,'OIDC callback rejected');
      assert.ok(claims);
      phase='logout';
      logoutState=random();
      const logout=oidc.buildEndSessionUrl(config,{client_id:clientId,id_token_hint:idToken,post_logout_redirect_uri:logoutCallback,state:logoutState});
      const end=await browser(logout);
      if(end.status===200&&end.headers.get('content-type')?.includes('text/html')){
      // Some providers require interactive logout confirmation. Never silently bypass it.
        return {callback:true,logout:'confirmation-required'};
      }
      const after=await redirectUrl(end);
      assert.equal(after.origin+after.pathname,logoutCallback,'Unexpected logout callback');
      assert.equal(await visit(after),200,'Logout callback rejected');
      return {callback:true,logout:true};
    }finally{
      if(server?.listening)await new Promise(resolve=>server.close(resolve));
      await rm(dir,{recursive:true,force:true});
    }
  } catch { throw Error(`oidc-${phase}`); }
}
