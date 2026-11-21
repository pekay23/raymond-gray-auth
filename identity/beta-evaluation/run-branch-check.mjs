import { runBranchCheck } from './branch-check.mjs';

try {
  const result = await runBranchCheck(process.env.IDENTITY_BRANCH_EVALUATION_URL);
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(error?.message?.startsWith('Synthetic branch check failed:') ? error.message : `Branch check failed: ${error?.name ?? 'Error'}`);
  process.exitCode = 1;
}
