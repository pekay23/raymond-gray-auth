const fs = require('fs');
const c = fs.readFileSync('identity/beta-evaluation/web/index.html', 'utf8');
const hasTotpImport = c.indexOf("import('/assets/totp-qr.mjs')");
console.log('Has totp-qr.mjs import:', hasTotpImport);
