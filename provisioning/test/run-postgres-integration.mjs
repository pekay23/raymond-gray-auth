import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';

const name = `rg-auth-prov-test-${randomUUID().slice(0, 8)}`;
const password = randomBytes(32).toString('base64url');
const migrationPassword = randomBytes(32).toString('base64url');
const runtimePassword = randomBytes(32).toString('base64url');
let containerStarted = false;

function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', windowsHide: true, ...options });
}

try {
  const started = run('docker', ['run', '--detach', '--rm', '--name', name, '-e', 'POSTGRES_DB=provisioning_test', '-e', 'POSTGRES_USER=synthetic_test', '-e', `POSTGRES_PASSWORD=${password}`, '-p', '127.0.0.1::5432', 'postgres:18.1']);
  if (started.status !== 0) throw new Error('Could not start isolated PostgreSQL test container');
  containerStarted = true;
  const mapped = run('docker', ['port', name, '5432/tcp']);
  if (mapped.status !== 0) throw new Error('Could not determine isolated PostgreSQL port');
  const port = Number(mapped.stdout.trim().split(':').at(-1));
  if (!Number.isInteger(port) || port < 1) throw new Error('Invalid isolated PostgreSQL port');

  const adminUrl = `postgresql://synthetic_test:${encodeURIComponent(password)}@127.0.0.1:${port}/provisioning_test`;
  const adminPool = new pg.Pool({ connectionString: adminUrl, max: 1, connectionTimeoutMillis: 1000 });
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { await adminPool.query('SELECT 1'); ready = true; break; }
    catch { await new Promise((resolve) => setTimeout(resolve, 500)); }
  }
  if (!ready) await adminPool.end();
  if (!ready) throw new Error('Isolated PostgreSQL did not become ready');

  await adminPool.query(`CREATE ROLE provisioning_migrator LOGIN PASSWORD '${migrationPassword}'`);
  await adminPool.query(`CREATE ROLE provisioning_runtime LOGIN PASSWORD '${runtimePassword}'`);
  await adminPool.query('ALTER DATABASE provisioning_test OWNER TO provisioning_migrator');
  await adminPool.query('ALTER SCHEMA public OWNER TO provisioning_migrator');
  await adminPool.query('GRANT CONNECT ON DATABASE provisioning_test TO provisioning_runtime');
  await adminPool.end();
  const migrationUrl = `postgresql://provisioning_migrator:${encodeURIComponent(migrationPassword)}@127.0.0.1:${port}/provisioning_test`;
  const runtimeUrl = `postgresql://provisioning_runtime:${encodeURIComponent(runtimePassword)}@127.0.0.1:${port}/provisioning_test`;
  const platform = Object.fromEntries(Object.entries(process.env).filter(([key]) => ['path', 'systemroot', 'windir', 'temp', 'tmp', 'pathext', 'comspec'].includes(key.toLowerCase())));
  const migrated = spawnSync(process.execPath, ['provisioning/scripts/migrate.mjs'], { encoding: 'utf8', windowsHide: true, env: { ...platform, PROVISIONING_MIGRATION_DATABASE_URL: migrationUrl } });
  if (migrated.status !== 0) throw new Error('Could not apply provisioning schema with isolated migration role');
  const testEnv = { ...platform, PROVISIONING_TEST_DATABASE_URL: runtimeUrl };
  const result = spawn(process.execPath, ['--test', 'provisioning/test/repository.integration.test.mjs'], { stdio: 'inherit', env: testEnv, windowsHide: true });
  const exitCode = await new Promise((resolve, reject) => {
    result.once('error', reject);
    result.once('exit', (code) => resolve(code ?? 1));
  });
  if (exitCode !== 0) process.exitCode = exitCode;
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
} finally {
  if (containerStarted) run('docker', ['rm', '--force', name]);
}
