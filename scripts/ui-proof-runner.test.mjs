import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runUiProof} from './ui-proof-runner.mjs';
import {proveUi} from './ui-proof-browser.mjs';

test('protected UI proof refuses local or unconfirmed execution before connecting',async()=>{
  await assert.rejects(runUiProof({}),/protected scope rejected/);
  await assert.rejects(runUiProof({GITHUB_ACTIONS:'true',GITHUB_REF:'refs/heads/main'}),/protected scope rejected/);
  await assert.rejects(proveUi({},{}),/proof assertion failed/);
});
