import { pathToFileURL } from 'node:url';

export async function hasSuccessfulStagingDeployment({ repository, sha, token, fetcher = fetch }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository || '') || !/^[a-f0-9]{40}$/.test(sha || '') || !token) return false;
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  async function read(url) {
    const response = await fetcher(url, { headers, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('GitHub deployment metadata unavailable.');
    return response.json();
  }
  const base = `https://api.github.com/repos/${repository}/deployments`;
  for (let page = 1; page <= 10; page++) {
    const deployments = await read(`${base}?sha=${sha}&environment=auth-staging&per_page=100&page=${page}`);
    if (!Array.isArray(deployments)) return false;
    for (const deployment of deployments) {
      if (deployment.sha !== sha || deployment.environment !== 'auth-staging') continue;
      const statuses = await read(`${base}/${deployment.id}/statuses?per_page=1`);
      if (statuses[0]?.state === 'success') return true;
    }
    if (deployments.length < 100) break;
  }
  return false;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const ready = await hasSuccessfulStagingDeployment({
      repository: process.env.GITHUB_REPOSITORY, sha: process.env.GITHUB_SHA, token: process.env.GH_TOKEN,
    });
    if (!ready) throw new Error('A successful protected Auth staging deployment for this exact commit is required.');
    console.log('Protected staging deployment verified for the release commit.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
