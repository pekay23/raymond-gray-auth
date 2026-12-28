import { verifyAuthReleaseHealth } from './release-health.mjs';

const cron = '11 * * * *';

export function createAuthWatchdog({ health = verifyAuthReleaseHealth } = {}) {
  return {
    async scheduled(controller, env) {
      if (controller.cron !== cron) throw new Error('Unexpected Auth watchdog schedule.');
      try {
        await health({
          fetcher: url => env.AUTH.fetch(new Request(url, {
            method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(20000),
            headers: { accept: 'application/json' },
          })),
        });
      } catch {
        // Only a fixed message reaches Cloudflare Issues.
        throw new Error('Protected Auth watchdog health check failed.');
      }
    },
  };
}
