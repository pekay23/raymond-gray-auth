import { pathToFileURL } from 'node:url';
import { verifyAuthReleaseHealth } from '../identity/beta-evaluation/release-health.mjs';
export { verifyAuthReleaseHealth };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await verifyAuthReleaseHealth();
    console.log('Production schema, anonymous session and OIDC discovery verified.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
