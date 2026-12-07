import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import squirrelStartup from 'electron-squirrel-startup';
import { registerAppScheme } from './app-protocol.js';
import { startDesktop } from './desktop.js';
import { resolveCliProjectPath } from './win-fs.js';

const pendingPaths = [];
let desktop;

function openProject(path) {
  if (!desktop) pendingPaths.push(path);
  else void desktop.openLocalFile(path).catch(() => desktop.openHub());
}

function focusDesktop() {
  const current = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  if (!current) return desktop?.openHub();
  if (current.isMinimized()) current.restore();
  current.focus();
}

if (squirrelStartup || !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  registerAppScheme();
  app.on('open-file', (event, filePath) => {
    const path = resolveCliProjectPath(['app', filePath], { isPackaged: true });
    if (path) {
      event.preventDefault();
      openProject(path);
    }
  });
  app.on('second-instance', (_event, argv, workingDirectory) => {
    const path = resolveCliProjectPath(argv, {
      baseDir: workingDirectory || process.cwd(), isPackaged: app.isPackaged,
    });
    if (path) openProject(path);
    else void focusDesktop();
  });
  app.on('activate', () => { if (desktop) void focusDesktop(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  void app.whenReady().then(async () => {
    if (app.dock && !app.isPackaged) {
      app.dock.setIcon(fileURLToPath(new URL('../assets/app-icon.png', import.meta.url)));
    }
    desktop = await startDesktop();
    const initial = resolveCliProjectPath(process.argv, { baseDir: process.cwd(), isPackaged: app.isPackaged });
    if (initial) pendingPaths.push(initial);
    const paths = [...new Set(pendingPaths.splice(0))];
    if (!paths.length) await desktop.openHub();
    else for (const path of paths) await desktop.openLocalFile(path).catch(() => desktop.openHub());
  }).catch(error => {
    console.error(error);
    app.exit(1);
  });
}
