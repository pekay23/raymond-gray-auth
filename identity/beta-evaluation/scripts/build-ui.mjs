import { copyFile, mkdir } from 'node:fs/promises';

const source = new URL('../web/client/', import.meta.url);
const output = new URL('../public/assets/', import.meta.url);
await mkdir(output, { recursive: true });
for (const name of ['admin.js', 'sign-in.js', 'portal.js', 'auth-shell.css']) {
  await copyFile(new URL(name, source), new URL(name, output));
}
