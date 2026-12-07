import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { AppError, ERROR_CODES } from '../shared/contracts/index.js';
import { fileDenied, localFileIdentity } from './files.js';
import { createWorkerClient, workerUnavailable } from './worker-client.js';

export function createProjectHost(fork, emit) {
  let binding = null;
  let closing;
  const jobs = new Map();

  const client = createWorkerClient(fork, {
    onEvent(message) {
      if (binding?.workerId !== message.sessionId) return;
      if (message.event === 'job.result') jobs.delete(message.jobId);
      emit({ ...message, sessionId: binding.publicId });
    },
    onExit() {
      if (!binding) return;
      binding.workerId = null;
      if (binding.closing) return;
      for (const [jobId, scope] of jobs) {
        emit({
          ...scope, type: 'event', event: 'job.result', sessionId: binding.publicId,
          jobId, ok: false, code: ERROR_CODES.WORKER_UNAVAILABLE, message: workerUnavailable().message, retryable: true,
        });
      }
      jobs.clear();
      // An in-flight operation may already have committed. Its caller gets a
      // retryable Result and can resubmit the exact mutation against the reopened DB.
      if (!binding.reconnecting) void connect(binding).catch(() => {});
    },
  });

  function requireBinding(sessionId) {
    if (!binding || sessionId !== binding.publicId) {
      throw new AppError(ERROR_CODES.SESSION_EXPIRED, '此窗口的项目会话已关闭或切换。');
    }
    return binding;
  }

  function connect(value) {
    if (value.workerId) return Promise.resolve();
    if (value.reconnecting) return value.reconnecting;
    const reconnect = Promise.resolve().then(async () => {
      const connectedFile = await localFileIdentity(value.path);
      const initialFileKey = value.keys.find(key => key.startsWith('file:'));
      if (initialFileKey && !connectedFile.keys.includes(initialFileKey)) {
        throw fileDenied('原项目文件已替换，请关闭窗口后重新打开。');
      }
      if (binding !== value || value.closing) throw workerUnavailable();
      const reply = await client.request('project.open', {
        path: value.path, readOnly: value.info.readOnly,
      }, randomUUID());
      if (binding !== value || value.closing) throw workerUnavailable();
      if (reply.project.id !== value.info.project.id) {
        await client.request('project.close', { sessionId: reply.sessionId }, randomUUID()).catch(() => {});
        throw fileDenied('原项目内容已替换，请重新打开。');
      }
      value.workerId = reply.sessionId;
      value.info = { ...reply, sessionId: value.publicId, fileName: basename(value.path) };
    }).finally(() => { value.reconnecting = null; });
    value.reconnecting = reconnect;
    return reconnect;
  }

  async function attach(method, file, params, requestId) {
    if (closing) await closing;
    if (binding?.closing) await detach();
    const reply = await client.request(method, { ...params, path: file.path }, requestId);
    let actual;
    try {
      actual = await localFileIdentity(file.path);
    } catch (error) {
      await client.request('project.close', { sessionId: reply.sessionId }, randomUUID()).catch(() => {});
      throw error;
    }
    const publicId = randomUUID();
    binding = {
      ...actual, publicId, workerId: reply.sessionId,
      info: { ...reply, sessionId: publicId, fileName: basename(actual.path) },
    };
    return binding.info;
  }

  async function send(method, params, requestId = randomUUID()) {
    const value = requireBinding(params.sessionId);
    if (value.closing) throw workerUnavailable();
    await connect(value);
    if (binding !== value || value.closing || !value.workerId) throw workerUnavailable();
    const result = await client.request(method, { ...params, sessionId: value.workerId }, requestId);
    if (binding !== value || value.closing) throw workerUnavailable();
    if (result?.jobId && ['map.prepareImport', 'map.prepareReplace', 'version.preparePublish',
      'tools.prepareAlignment', 'tools.prepareRecognition', 'legacy.prepare'].includes(method)) {
      const { mapId, versionId, expectedRevision: revision } = params;
      jobs.set(result.jobId, { mapId, versionId, revision, requestId });
    }
    if (Array.isArray(result?.maps)) value.info.maps = result.maps;
    if (method === 'map.list') value.info.maps = result;
    return result;
  }

  async function current() {
    if (!binding) return null;
    const value = binding;
    await send('map.list', { sessionId: value.publicId });
    return value.info;
  }

  function detach() {
    if (closing) return closing;
    const previous = binding;
    if (previous) previous.closing = true;
    jobs.clear();
    closing = Promise.resolve().then(async () => {
      try {
        if (previous?.workerId) await client.request('project.close', { sessionId: previous.workerId }, randomUUID());
      } catch {
        // The exit wait below still confirms that a failed worker released its handles.
      } finally {
        if (previous) previous.workerId = null;
        await client.stop();
      }
      binding = null;
      return { closed: true };
    }).finally(() => { closing = null; });
    return closing;
  }

  return {
    attach, send, current, detach, requireBinding,
    get sessionId() { return binding?.publicId ?? null; },
    get path() { return binding?.path ?? ''; },
  };
}
