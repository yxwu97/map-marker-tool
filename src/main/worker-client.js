import { setTimeout as delay } from 'node:timers/promises';
import { AppError, ERROR_CODES } from '../shared/contracts/index.js';

export function workerUnavailable() {
  return new AppError(ERROR_CODES.WORKER_UNAVAILABLE, '项目后台暂时不可用，请重试当前操作。', {
    retryable: true,
  });
}

export function createWorkerClient(fork, { onEvent, onExit }) {
  let child;
  const pending = new Map();

  function rejectPending() {
    for (const entry of pending.values()) entry.reject(workerUnavailable());
    pending.clear();
  }

  function start() {
    if (child) return child;
    const instance = fork();
    let resolveExit;
    const exited = new Promise(resolve => { resolveExit = resolve; });
    const active = { instance, exited, accepting: true, stopRequested: false };
    child = active;
    instance.on('exit', () => {
      resolveExit();
      if (child !== active) return;
      child = undefined;
      rejectPending();
      onExit();
    });
    instance.on('error', () => {
      if (child !== active) return;
      active.accepting = false;
      rejectPending();
    });
    instance.on('spawn', () => {
      if (active.stopRequested) instance.kill();
    });
    instance.on('message', message => {
      if (child !== active || !active.accepting || !message) return;
      if (message.type === 'event') {
        onEvent(message);
        return;
      }
      const entry = message.type === 'result' && pending.get(message.requestId);
      if (!entry) return;
      pending.delete(message.requestId);
      if (message.ok) entry.resolve(message.value);
      else entry.reject(new AppError(message.code, message.message, message));
    });
    return active;
  }

  function request(method, params, requestId) {
    return new Promise((resolve, reject) => {
      try {
        const active = start();
        if (!active.accepting) throw workerUnavailable();
        pending.set(requestId, { resolve, reject });
        active.instance.postMessage({ method, params, requestId });
      } catch {
        pending.delete(requestId);
        reject(workerUnavailable());
      }
    });
  }

  async function stop(timeoutMs = 1500) {
    if (!child) return;
    const active = child;
    active.accepting = false;
    active.stopRequested = true;
    rejectPending();
    active.instance.kill();
    const timeout = new AbortController();
    try {
      await Promise.race([
        active.exited,
        delay(timeoutMs, undefined, { signal: timeout.signal }).then(() => {
          throw new AppError(ERROR_CODES.WORKER_UNAVAILABLE,
            '项目后台仍在退出，请稍候再关闭项目。', { retryable: true });
        }),
      ]);
    } finally {
      timeout.abort();
    }
  }

  return { request, stop };
}
