import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { readEvaluationConfig } from './evaluation-config.mjs';

test('evaluation accepts only loopback and its isolated database', () => {
  assert.equal(readEvaluationConfig({}).origin, 'http://127.0.0.1:4300');
  for (const env of [
    { IDENTITY_EVALUATION_ORIGIN: 'https://example.com' },
    { IDENTITY_EVALUATION_ORIGIN: 'http://localhost:4300/path' },
    { IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://x:x@example.com/identity_evaluation' },
    { IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://x:x@localhost/production' },
  ]) assert.throws(() => readEvaluationConfig(env));
});
