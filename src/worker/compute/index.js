import { Worker } from 'node:worker_threads';
import { AppError, ERROR_CODES } from '../../shared/contracts/index.js';

const entry = new URL('./entry.js', import.meta.url);
const cancelled = () => new AppError(ERROR_CODES.JOB_CANCELLED, '作业已取消。');

export function createComputeQueue() {
  const pending = [];
  let current = null;
  let worker = null;
  let terminating = null;
  let closed = false;

  function onFailure(instance, error) {
    if (worker !== instance) return;
    const failed = current;
    current = null;
    worker = null;
    failed?.reject(error);
    pump();
  }

  function launch() {
    const instance = new Worker(entry);
    instance.on('error', () => onFailure(instance,
      new AppError(ERROR_CODES.WORKER_UNAVAILABLE, '计算线程异常退出，请重试。', { retryable: true })));
    instance.on('exit', () => onFailure(instance,
      new AppError(ERROR_CODES.WORKER_UNAVAILABLE, '计算线程已退出，请重试。', { retryable: true })));
    instance.on('message', message => {
      if (worker !== instance || message.id !== current?.id) return;
      if ('phase' in message) {
        current.progress(message.phase, message.progress);
        return;
      }
      const completed = current;
      current = null;
      if (message.error) {
        const { code, message: description, ...options } = message.error;
        completed.reject(new AppError(code, description, options));
      } else {
        completed.resolve(message.value);
      }
      pump();
    });
    return instance;
  }

  function pump() {
    if (closed || terminating || current || !pending.length) return;
    const next = pending.shift();
    try {
      worker ??= launch();
      current = next;
      worker.postMessage({ id: next.id, kind: next.kind, input: next.input });
    } catch (error) {
      current = null;
      next.reject(error);
      pump();
    }
  }

  function run(id, kind, input, progress = () => {}) {
    if (closed) return Promise.reject(cancelled());
    return new Promise((resolve, reject) => {
      pending.push({ id, kind, input, progress, resolve, reject });
      pump();
    });
  }

  function cancel(id) {
    const index = pending.findIndex(task => task.id === id);
    if (index >= 0) {
      pending.splice(index, 1)[0].reject(cancelled());
      return true;
    }
    if (current?.id !== id) return false;
    current.reject(cancelled());
    current = null;
    const interrupted = worker;
    worker = null;
    terminating = interrupted.terminate().catch(() => {}).finally(() => {
      terminating = null;
      pump();
    });
    return true;
  }

  async function close() {
    closed = true;
    for (const task of pending.splice(0)) task.reject(cancelled());
    if (current) cancel(current.id);
    if (worker) {
      const idle = worker;
      worker = null;
      await idle.terminate();
    }
    await terminating;
  }

  return { run, cancel, close };
}
