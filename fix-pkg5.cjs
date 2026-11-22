const fs = require('fs');
const content = fs.readFileSync('C:/Projects/raymond-gray-auth/package.json', 'utf8');
const searchStr = '"test": "bun test"\n  },\n  "engines": {';
const replaceStr = '"test": "bun test"\n  },\n  "devDependencies": {\n    "eslint": "^9.0.0",\n    "playwright": "^1.65.0"\n  },\n  "engines": {';
const cleaned = content.replace(searchStr, replaceStr);
fs.writeFileSync('C:/Projects/raymond-gray-auth/package.json', cleaned);
console.log('Done. Changed:', content !== cleaned);
console.log('Search found:', content.includes(searchStr));