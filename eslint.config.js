import eslint from 'eslint';

export default [
  {
    files: ['**/*.mjs', '**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        browser: true,
        es2022: true,
        node: true,
      },
    },
    rules: {
      indent: ['error', 2],
      'linebreak-style': 'off',
      quotes: ['error', 'single'],
      semi: ['error', 'always'],
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      'no-console': 'off',
      'no-unused-expressions': 'off',
      'prefer-const': 'error',
      'no-var': 'error',
      'object-shorthand': 'error',
      'prefer-arrow-callback': 'error',
      'prefer-template': 'error',
    },
  },
  {
    ignores: [
      'node_modules/',
      '**/.preview-upload-account/**',
      'kilo-sessions/**',
      'check-*.cjs',
      'inline-totp.cjs',
      'reset-mfa.cjs',
      'test-parse.cjs',
      '**/.env*',
      'dist/',
      'realm-import/',
      'themes/',
      '*.pyc',
      '*.tar.gz',
      'package-lock.json',
      'bun.lock',
      'bun.lockb',
      'identity/beta-evaluation/public/assets/',
      'identity/beta-evaluation/.cloudflare-stage-assets/',
      'identity/beta-evaluation/.preview-upload-account/public/assets/',
    ],
  },
];
