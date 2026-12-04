import { parentPort } from 'node:worker_threads';
import { errorResult } from '../../shared/contracts/index.js';
import { computeTask } from './tasks.js';

parentPort.on('message', async ({ id, kind, input }) => {
  try {
    const value = await computeTask(kind, input, (phase, progress) => {
      parentPort.postMessage({ id, phase, progress });
    });
    parentPort.postMessage({ id, value });
  } catch (error) {
    parentPort.postMessage({ id, error: errorResult(id, error) });
  }
});
