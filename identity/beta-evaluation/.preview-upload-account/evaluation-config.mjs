import { isIP } from 'node:net';

export function readEvaluationConfig(env = process.env) {
  const origin = new URL(env.IDENTITY_EVALUATION_ORIGIN ?? 'http://127.0.0.1:4300');
  const loopback = origin.hostname === 'localhost' || origin.hostname === '127.0.0.1' || origin.hostname === '[::1]';
  if (!loopback || origin.protocol !== 'http:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) throw new Error('Identity evaluation origin must be an exact loopback HTTP origin.');
  const database = new URL(env.IDENTITY_EVALUATION_DATABASE_URL ?? 'postgresql://synthetic:synthetic@127.0.0.1:5432/identity_evaluation');
  const host = database.hostname.replace(/^\[|\]$/g, '');
  if (!['postgres:', 'postgresql:'].includes(database.protocol) || !(host === 'localhost' || host === '127.0.0.1' || (isIP(host) === 6 && host === '::1')) || database.pathname !== '/identity_evaluation') throw new Error('Identity evaluation database must be the isolated loopback identity_evaluation database.');
  return { origin: origin.origin, databaseUrl: database.href };
}
