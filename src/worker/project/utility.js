import { createProjectService } from './index.js';
import { createExportMethods } from './export-service.js';
import { createLegacyMethods } from './legacy-service.js';
import { createPublishMethods } from './publish-service.js';
import { createToolMethods } from './tools-service.js';

const port = process.parentPort;
const service = createProjectService({
  emit: event => port.postMessage({ type: 'event', ...event }),
  extensions: {
    ...createPublishMethods(),
    ...createToolMethods(),
    ...createExportMethods(),
    ...createLegacyMethods(),
  },
});

port.on('message', async ({ data }) => {
  const { method, params, requestId } = data;
  const result = await service.dispatch(method, params, requestId);
  port.postMessage({ type: 'result', ...result });
});
