const fs = require('fs');
const c = fs.readFileSync('identity/beta-evaluation/web/index.html', 'utf8');
console.log('Size:', c.length);
