const fs = require('fs');
const content = fs.readFileSync('C:/Projects/raymond-gray-auth/package.json', 'utf8');
const cleaned = content.replace(
  '    "test": "bun test"\n  },\n  "engines": {',
  '    "test": "bun test"\n  },\n  "devDependencies": {\n    "eslint": "^9.0.0",\n    "playwright": "^1.65.0"\n  },\n  "engines": {'
);
fs.writeFileSync('C:/Projects/raymond-gray-auth/package.json', cleaned);
console.log('Done. Changed:', content !== cleaned);