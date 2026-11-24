const t = 'vcp_6I9r2Nv3ANplL3Qx62dyPIWzfpWOlkr8leLGLJFX7KZJv3c27d06R3cZ';
const pid = 'prj_ZHwGsWF9J4D0xudMJ2V4hEiRxf5M';
const c = new AbortController();
setTimeout(() => c.abort(), 10000);
fetch('https://api.vercel.com/v9/projects/' + pid, { headers: { 'Authorization': 'Bearer ' + t }, signal: c.signal })
  .then(r => r.json())
  .then(d => {
    console.log('deploymentProtection:', JSON.stringify(d.deploymentProtection));
    console.log('passwordProtection:', JSON.stringify(d.passwordProtection));
  })
  .catch(e => console.error('ERR:', e.message));
