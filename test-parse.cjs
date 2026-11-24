const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('console', msg => console.log('CONSOLE:', msg.text()));
  page.on('pageerror', err => console.log('PAGE ERROR:', err.message));
  await page.goto('http://localhost:4300/admin');
  await page.waitForTimeout(3000);
  const result = await page.evaluate(async () => {
    try {
      const resp = await fetch('/assets/admin.js');
      const text = await resp.text();
      try {
        new Function(text);
        return 'PARSE OK';
      } catch (e) {
        return 'PARSE ERROR: ' + e.message;
      }
    } catch (e) {
      return 'FETCH ERROR: ' + e.message;
    }
  });
  console.log('Result:', result);
  await browser.close();
})();
