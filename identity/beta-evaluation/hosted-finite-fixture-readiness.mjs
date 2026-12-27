// Test-runner readiness only: does not modify the Auth Worker, guard or credentials.
export async function waitForProtectedStage({
  expectedVersion, previousVersion, expectsTemporaryAccess, readActive, readStatuses,
  onStatus=()=>{}, now=Date.now, sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
  timeoutMs=60000, intervalMs=3000,
}) {
  const deadline=now()+timeoutMs;
  const target=expectsTemporaryAccess?200:404;
  let stable=0,attempt=0;
  for (;;) {
    const remaining=deadline-now();
    if(remaining<=0)throw Error('Stage readiness timeout');
    const requestTimeout=Math.min(remaining,10000);
    const [version,statuses]=await Promise.all([readActive(requestTimeout),readStatuses(requestTimeout)]);
    attempt++;
    const {anonymous,wrong,temporary}=statuses;
    // Log statuses and only the control-plane state category, never URLs, response bodies or credentials.
    const state=version===expectedVersion?'expected':version===previousVersion?'previous':'unexpected';
    onStatus({attempt,state,anonymous,wrong,temporary});
    if(anonymous!==404||wrong!==404)throw Error('Stage negative access check failed');
    if(state==='unexpected')throw Error('Unexpected stage version');
    if(temporary!==404&&temporary!==200)throw Error('Unexpected temporary access status');
    if(now()>=deadline)throw Error('Stage readiness timeout');
    if(state==='expected'&&temporary===target) {
      if(++stable>=2)return {attempts:attempt,temporary};
    } else stable=0;
    await sleep(Math.min(intervalMs,Math.max(0,deadline-now())));
  }
}
