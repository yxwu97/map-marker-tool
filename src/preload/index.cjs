const { contextBridge, ipcRenderer } = require('electron');

const requestChannel = 'map-marker:request';
const jobChannel = 'map-marker:job';
const closeChannel = 'map-marker:close-requested';
const versionArgument = '--map-marker-app-version=';
const appVersion = process.argv.findLast(value => value.startsWith(versionArgument))?.slice(versionArgument.length);
const platformArgument = '--map-marker-platform=';
const platform = process.argv.findLast(value => value.startsWith(platformArgument))?.slice(platformArgument.length)
  ?? process.platform;

const call = method => (params = {}) => ipcRenderer.invoke(requestChannel, method, params);
const namespace = (group, keys) => Object.fromEntries(keys.map(name => [name, call(group + '.' + name)]));

function subscribe(channel, listener) {
  if (typeof listener !== 'function') throw new TypeError('需要事件处理函数');
  const receive = (_event, payload) => listener(payload);
  ipcRenderer.on(channel, receive);
  return () => ipcRenderer.removeListener(channel, receive);
}

function onCloseRequested(listener) {
  const unsubscribe = subscribe(closeChannel, listener);
  void call('window.setCloseGuard')({ active: true });
  return () => {
    unsubscribe();
    void call('window.setCloseGuard')({ active: false });
  };
}

contextBridge.exposeInMainWorld('mapMarker', {
  appVersion,
  platform,
  files: namespace('files', ['pick', 'release', 'reveal']),
  project: namespace('project', [
    'create', 'open', 'openRecent', 'revealRecent', 'removeRecent', 'current', 'recent', 'close', 'backup', 'saveAs',
  ]),
  map: namespace('map', [
    'list', 'listVersions', 'getVersion', 'delete', 'prepareImport', 'commitImport', 'prepareReplace', 'commitReplace',
    'restoreBeforeReplace',
  ]),
  draft: namespace('draft', ['preview', 'apply', 'undo', 'redo', 'discard']),
  version: namespace('version', ['preparePublish', 'publish', 'derive']),
  tools: namespace('tools', [
    'prepareAlignment', 'applyAlignment', 'updateCalibration', 'prepareRecognition', 'applyRecognition',
  ]),
  legacy: namespace('legacy', ['prepare', 'commit']),
  export: namespace('export', ['prepare', 'save', 'savePng']),
  preferences: namespace('preferences', ['get', 'setLayout', 'setView', 'getSettings', 'pickProjectDir', 'setUi']),
  app: namespace('app', ['openRepoUrl', 'openCompanyUrl', 'openUserManual']),
  job: { cancel: call('job.cancel'), subscribe: listener => subscribe(jobChannel, listener) },
  clipboard: namespace('clipboard', ['writeText']),
  window: { onCloseRequested, confirmClose: call('window.confirmClose') },
});
