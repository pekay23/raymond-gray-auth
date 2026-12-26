import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const stageRoot = resolve(projectRoot, '.preview-upload-account');
const expectedProjectId = 'prj_ZHwGsWF9J4D0xudMJ2V4hEiRxf5M';
if (relative(projectRoot, stageRoot) !== '.preview-upload-account') {
  throw new Error('Deployment staging path is outside the expected project directory.');
}

const linkPath = resolve(stageRoot, '.vercel', 'project.json');
const projectLink = JSON.parse(await readFile(linkPath, 'utf8'));
if (projectLink.projectId !== expectedProjectId) {
  throw new Error('The staging directory is not linked to the existing Raymond Gray auth Vercel project.');
}

const sourceFiles = [
  'api/index.mjs',
  'auth.mjs',
  'evaluation-config.mjs',
  'handler.mjs',
  'client-registration-policy.mjs',
  'control-plane.mjs',
  'admin-read-model.mjs',
  'mfa-assurance.mjs',
  'bun.lock',
  'package.json',
  'scripts/prepare-vercel-deploy.mjs',
  'step-up.mjs',
  'vercel.json',
  'web/index.html',
  'web/admin.html',
  'public/assets/logo.webp',
  'public/assets/rg-logo-dark.png',
  'public/assets/auth-shell.css',
  'public/assets/portal.js',
  'public/assets/passkey-client.mjs',
  'public/assets/totp-qr.mjs',
  'public/assets/sign-in.css',
  'public/assets/sign-in.js',
  'public/assets/admin.js',
  'public/assets/workshop.webp',
  'scripts/build-passkey-client.mjs',
  'scripts/build-ui.mjs',
  'web/client/admin.js',
  'web/client/sign-in.js',
  'web/client/portal.js',
  'web/client/auth-shell.css',
  'web/passkey-client.entry.mjs',
  'web/totp-qr.entry.mjs',
];

for (const path of sourceFiles) {
  const source = resolve(projectRoot, path);
  const destination = resolve(stageRoot, path);
  const destinationRelative = relative(stageRoot, destination);
  if (destinationRelative.startsWith(`..${sep}`) || destinationRelative === '..') {
    throw new Error(`Refusing to stage an unexpected path: ${path}`);
  }
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(source, destination);
}

console.log(`Prepared ${sourceFiles.length} deployment files for the existing auth project.`);
