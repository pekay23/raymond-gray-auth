import './build-ui.mjs';
import { mkdir, readFile, writeFile, cp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
const base = new URL('../',import.meta.url);
const out = new URL('.cloudflare-stage-assets/',base);
// Clean only the generated Cloudflare asset directory so stale script hashes cannot be served.
await rm(out,{recursive:true,force:true});
await mkdir(new URL('assets/',out),{recursive:true});
await cp(new URL('public/assets/',base),new URL('assets/',out),{recursive:true});
// Bundle the passkey client from the locked provider version for this release.
await build({entryPoints:[fileURLToPath(new URL('web/passkey-client.entry.mjs',base))],outfile:fileURLToPath(new URL('assets/passkey-client.mjs',out)),bundle:true,format:'esm',platform:'browser',target:['es2022'],minify:true,legalComments:'none'});
// Rebuild the QR module: the committed asset is an obsolete global-script bundle.
await build({entryPoints:[fileURLToPath(new URL('web/totp-qr.entry.mjs',base))],outfile:fileURLToPath(new URL('assets/totp-qr.mjs',out)),bundle:true,format:'esm',platform:'browser',target:['es2022'],minify:true,legalComments:'none'});
for (const page of ['index','admin','auth-error']) {
  const html=await readFile(new URL(`web/${page}.html`,base),'utf8');
  if(/<script(?=[\s>])(?![^>]*\bsrc=)[^>]*>/i.test(html)||/<style(?=[\s>])/i.test(html)||/\son[a-z]+\s*=/i.test(html)) throw Error(`Unexpected inline executable markup: ${page}`);
  await writeFile(new URL(`${page}.html`,out),html);
}
for (const file of ['employee-invitation.html','employee-invitation.js','employee-invitation.css']) {
  await cp(new URL(`../../provisioning/web/${file}`,base), new URL(file,out));
}
console.log('Prepared static Auth HTML and externalized trusted script/style assets.');
