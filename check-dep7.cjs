const t = 'vcp_6I9r2Nv3ANplL3Qx62dyPIWzfpWOlkr8leLGLJFX7KZJv3c27d06R3cZ';
const uid = 'dpl_4YVWreaHTF8Uro8CBnTxyRTUK4FQ';
const c = new AbortController();
setTimeout(() => c.abort(), 10000);
fetch('https://api.vercel.com/v13/deployments/' + uid, { headers: { 'Authorization': 'Bearer ' + t }, signal: c.signal })
  .then(r => r.json())
  .then(d => {
    console.log('State:', d.readyState || d.state);
    console.log('Target:', d.target);
    console.log('URL:', d.url);
  })
  .catch(e => console.error('ERR:', e.message));
