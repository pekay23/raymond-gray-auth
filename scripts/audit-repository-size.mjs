import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const groups = new Map();
const largest = [];
let bytes = 0;
for (const file of files) {
  let stat;
  try { stat = statSync(file); } catch { continue; }
  if (!stat.isFile()) continue;
  const area = file.includes('/') ? file.split('/')[0] : '(root)';
  const group = groups.get(area) || { files: 0, bytes: 0 };
  group.files++;
  group.bytes += stat.size;
  groups.set(area, group);
  bytes += stat.size;
  largest.push({ file, bytes: stat.size });
}
console.log(JSON.stringify({
  trackedFiles: files.length,
  workingTreeBytes: bytes,
  areas: Object.fromEntries([...groups].sort((a, b) => b[1].bytes - a[1].bytes)),
  largest: largest.sort((a, b) => b.bytes - a.bytes).slice(0, 20)
}, null, 2));
