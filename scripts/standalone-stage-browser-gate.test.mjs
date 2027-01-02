import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
import {chromium} from 'playwright';
import {installGate} from './standalone-stage-browser-proof.mjs';
import {callback} from './standalone-stage-proof-guard.mjs';

test('browser gate keeps the synthetic header on the exact origin across redirects', {timeout:30000}, async ()=>{
  let externalRequests=0, protectedRequests=0, browser;
  const outside=createServer((req,res)=>{externalRequests++;res.end('outside');});
  const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve(server.address().port)));
  const outsidePort=await listen(outside);
  const provider=createServer((req,res)=>{
    assert.equal(req.headers['x-rg-standalone-proof-token'],'synthetic-gate');
    protectedRequests++;
    if(req.url==='/redirect') {res.writeHead(302,{location:'/ok'});res.end();}
    else if(req.url==='/outside') {res.writeHead(302,{location:`http://127.0.0.1:${outsidePort}/`});res.end();}
    else if(req.url==='/callback') {res.writeHead(302,{location:`${callback}?code=synthetic`});res.end();}
    else res.end('ok');
  });
  const port=await listen(provider);
  try {
    const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:undefined});
    const context=await browser.newContext({serviceWorkers:'block'});
    const page=await context.newPage();
    const received=await installGate(await context.newCDPSession(page),`http://127.0.0.1:${port}`,callback,'synthetic-gate');
    await page.goto(`http://127.0.0.1:${port}/redirect`);
    assert.equal(await page.locator('body').innerText(),'ok');
    await page.goto(`http://127.0.0.1:${port}/callback`);
    assert.equal(received()?.searchParams.get('code'),'synthetic');
    await assert.rejects(page.goto(`http://127.0.0.1:${port}/outside`));
    assert.equal(externalRequests,0);
    assert.ok(protectedRequests>=4);
  } finally {
    if(browser) await browser.close();
    await Promise.all([new Promise(r=>provider.close(r)),new Promise(r=>outside.close(r))]);
  }
});
