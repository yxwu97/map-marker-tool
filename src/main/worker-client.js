import { AppError, ERROR_CODES } from '../shared/contracts/index.js';

export function workerUnavailable() {
  return new AppError(ERROR_CODES.WORKER_UNAVAILABLE, '项目后台暂时不可用，请重试当前操作。', {
    retryable: true,
  });
}

export function createWorkerClient(fork, { onEvent, onExit }) {
  let child;
  const pending = new Map();

  function disconnect(instance) {
    if (child !== instance) return;
    child = undefined;
    for (const entry of pending.values()) entry.reject(workerUnavailable());
    pending.clear();
    onExit();
  }

  function start() {
    if (child) return;
    const instance = fork();
    child = instance;
    instance.on('exit', () => disconnect(instance));
    instance.on('error', () => disconnect(instance));
    instance.on('message', message => {
      if (child !== instance || !message) return;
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
  }

  function request(method, params, requestId) {
    return new Promise((resolve, reject) => {
      try {
        start();
        pending.set(requestId, { resolve, reject });
        child.postMessage({ method, params, requestId });
      } catch {
        pending.delete(requestId);
        reject(workerUnavailable());
      }
    });
  }

  function stop() {
    if (!child) return;
    const instance = child;
    disconnect(instance);
    instance.kill();
  }

  return { request, stop };
}
