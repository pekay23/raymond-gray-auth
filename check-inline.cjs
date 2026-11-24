const fs = require('fs');
const c = fs.readFileSync('identity/beta-evaluation/web/index.html', 'utf8');
const hasData = c.indexOf('data:text/javascript');
const hasTotp = c.indexOf('totp-qr.mjs');
console.log('data idx:', hasData);
console.log('totp idx:', hasTotp);
