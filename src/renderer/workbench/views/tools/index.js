import { mountAlignment, mountDisplay } from './raster-display.js';
import { mountCalibration } from './calibration.js';
import { mountRecognition } from './recognition.js';

const pages = {
  display: mountDisplay,
  raster: mountAlignment,
  calibration: mountCalibration,
};

export function install(workbench) {
  if (!document.getElementById('tool-page-styles')) {
    const stylesheet = document.createElement('link');
    stylesheet.id = 'tool-page-styles';
    stylesheet.rel = 'stylesheet';
    stylesheet.href = new URL('./tools.css', import.meta.url).href;
    document.head.append(stylesheet);
  }
  for (const [name, mount] of Object.entries(pages)) {
    workbench.registerCommand('tool.' + name, target => workbench.openTool('tool.' + name, options => mount({
      ...options, target, context: workbench.context(),
    })));
  }
  workbench.registerCommand('tool.recognition', target => workbench.openRecognition(target, options => mountRecognition({
    ...options, context: workbench.context(),
  })));
}
