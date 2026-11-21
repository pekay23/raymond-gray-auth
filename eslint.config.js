{
  "env": {
    "browser": true,
    "es2022": true,
    "node": true
  },
  "extends": [
    "eslint:recommended"
  ],
  "parserOptions": {
    "ecmaVersion": "latest",
    "sourceType": "module"
  },
  "rules": {
    "indent": ["error", 2],
    "linebreak-style": ["error", "unix"],
    "quotes": ["error", "single"],
    "semi": ["error", "always"],
    "no-unused-vars": ["warn", { "argsIgnorePattern": "^_" }],
    "no-console": "off",
    "no-unused-expressions": "off",
    "prefer-const": "error",
    "no-var": "error",
    "object-shorthand": "error",
    "prefer-arrow-callback": "error",
    "prefer-template": "error"
  },
  "overrides": [
    {
      "files": ["*.mjs"],
      "parserOptions": {
        "sourceType": "module"
      }
    },
    {
      "files": ["*.test.js", "*.spec.js", "scripts/*.mjs"],
      "env": {
        "jest": true,
        "mocha": true
      }
    }
  ],
  "ignorePatterns": [
    "node_modules/",
    "dist/",
    "realm-import/",
    "themes/",
    "*.pyc",
    "*.tar.gz",
    "package-lock.json",
    "bun.lock"
  ]
}