import { mkdir, readFile, writeFile, cp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
const base = new URL('../',import.meta.url);
const out = new URL('.cloudflare-stage-assets/',base);
// Clean only the generated Cloudflare asset directory so stale script hashes cannot be served.
await rm(out,{recursive:true,force:true});
await mkdir(new URL('assets/',out),{recursive:true});
await cp(new URL('public/assets/',base),new URL('assets/',out),{recursive:true});
// Rebuild the QR module: the committed asset is an obsolete global-script bundle.
await build({entryPoints:[fileURLToPath(new URL('web/totp-qr.entry.mjs',base))],outfile:fileURLToPath(new URL('assets/totp-qr.mjs',out)),bundle:true,format:'esm',platform:'browser',target:['es2022'],minify:true,legalComments:'none'});
for (const page of ['index','admin']) {
  let html=await readFile(new URL(`web/${page}.html`,base),'utf8');
  // Externalize trusted inline code, preserving script order and deferring execution until the DOM exists.
  for(const [tag,ext] of [['script','js'],['style','css']]) {
    const pattern=new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`,'gi');
    const matches=[...html.matchAll(pattern)];
    if(!matches.length)throw Error(`Missing ${tag} in ${page}`);
    for(const match of matches){
      // The checked-in canonical module includes the real passkey loader and browser-local TOTP QR renderer.
      const body=page==='index' && tag==='script' && match[1].startsWith('const $ = id => document.getElementById(id);') ? await readFile(new URL('public/assets/sign-in.js',base),'utf8') : match[1];
      const hash=createHash('sha256').update(body).digest('hex').slice(0,16);
      const name=`${page}-${hash}.${ext}`;
      await writeFile(new URL(`assets/${name}`,out),body);
      const replacement=tag==='script'?`<script src="/assets/${name}" defer></script>`:`<link rel="stylesheet" href="/assets/${name}">`;
      html=html.replace(match[0],replacement);
    }
  }
  if(/<script(?=[\s>])(?![^>]*\bsrc=)[^>]*>/i.test(html)||/<style(?=[\s>])/i.test(html)||/\son[a-z]+\s*=/i.test(html))throw Error(`Unexpected inline executable markup: ${page}`);
  await writeFile(new URL(`${page}.html`,out),html);
}
console.log('Prepared static Auth HTML and externalized trusted script/style assets.');
