import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export function resolveAuthReleaseGate(value) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error('AUTH_PRODUCTION_DEPLOY_ENABLED must be explicitly true or false.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const enabled = resolveAuthReleaseGate(process.env.DEPLOY_ENABLED);
    if (!process.env.GITHUB_OUTPUT || !process.env.GITHUB_STEP_SUMMARY) {
      throw new Error('GitHub Actions output paths are required.');
    }
    await appendFile(process.env.GITHUB_OUTPUT, `enabled=${enabled}\n`);
    await appendFile(process.env.GITHUB_STEP_SUMMARY, enabled
      ? 'Production deployment is enabled. Exact-commit staging and all release checks are still required.\n'
      : 'Production deployment is disabled. No Worker deployment was attempted.\n');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
