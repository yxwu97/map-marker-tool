const bridge = () => window.mapMarker;

const failure = (code, message) => ({ ok: false, code, message });

export async function request(method, params = {}) {
  const [group, name] = method.split('.');
  const deliver = bridge()?.[group]?.[name];
  if (typeof deliver !== 'function') return failure('IO_ERROR', '桌面接口暂不可用。');
  try {
    return await deliver(params);
  } catch {
    return failure('IO_ERROR', '桌面连接中断，请重试。');
  }
}

export async function waitJob(method, params, { signal, onProgress } = {}) {
  const early = new Map();
  let jobId;
  let finish;
  let cancelled = false;
  if (signal?.aborted) return failure('JOB_CANCELLED', '作业已取消。');
  const completion = new Promise(resolve => { finish = resolve; });
  const onJobEvent = event => {
    if (event.sessionId !== params.sessionId) return;
    if (!jobId) {
      if (event.event === 'job.result' && early.size < 16) early.set(event.jobId, event);
      return;
    }
    if (event.jobId !== jobId) return;
    if (event.event === 'job.result') finish({ ...event, jobId });
    if (event.event === 'job.progress') onProgress?.(event);
  };
  const unsubscribe = bridge()?.job?.subscribe(onJobEvent);
  const abort = () => {
    cancelled = true;
    if (jobId) void request('job.cancel', { sessionId: params.sessionId, jobId });
    finish(failure('JOB_CANCELLED', '作业已取消。'));
  };
  signal?.addEventListener('abort', abort, { once: true });
  let timeout;
  try {
    const start = await request(method, params);
    if (!start.ok) return start;
    jobId = start.value.jobId;
    if (!jobId) return start;
    if (cancelled) {
      void request('job.cancel', { sessionId: params.sessionId, jobId });
      return completion;
    }
    if (early.has(jobId)) finish({ ...early.get(jobId), jobId });
    timeout = setTimeout(() => {
      void request('job.cancel', { sessionId: params.sessionId, jobId });
      finish(failure('IO_ERROR', '后台作业未返回，请重试。'));
    }, 180_000);
    return await completion;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
    unsubscribe?.();
  }
}
