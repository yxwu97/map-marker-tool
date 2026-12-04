import { mock } from 'node:test';

// Drive the real utility across midnight without altering the host clock or the application protocol.
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-03T15:59:50Z') });
let crossedMidnight = false;
process.parentPort.on('message', ({ data }) => {
  if (!crossedMidnight && data?.method === 'version.publish') {
    crossedMidnight = true;
    mock.timers.setTime(Date.parse('2026-12-03T16:00:15Z'));
  }
});

await import('../../../src/worker/project/utility.js');
