const fs = require('fs');
const totpQrJs = fs.readFileSync('identity/beta-evaluation/public/assets/totp-qr.mjs', 'utf8');
let html = fs.readFileSync('identity/beta-evaluation/web/index.html', 'utf8');

// Find the sign-in.js script tag and prepend the totp-qr.mjs code
const totpScript = '<script>' + totpQrJs + '</script>\n';
html = html.replace('<script>', totpScript + '<script>', 1);

// Replace the stub with a reference to the global function
html = html.replace(
  "const { createTotpQrDataUrl } = { createTotpQrDataUrl: (uri) => 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjwvc3ZnPg==' };",
  "const { createTotpQrDataUrl } = (typeof window.createTotpQrDataUrl === 'function') ? { createTotpQrDataUrl: window.createTotpQrDataUrl } : { createTotpQrDataUrl: (uri) => 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjwvc3ZnPg==' };"
);

fs.writeFileSync('identity/beta-evaluation/web/index.html', html);
console.log('Updated');
