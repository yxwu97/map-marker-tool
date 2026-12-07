import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserWindow, app } from 'electron';
import { registerAppScheme } from '../../../src/main/app-protocol.js';
import { startDesktop } from '../../../src/main/desktop.js';
import { createProjectService } from '../../../src/worker/project/index.js';
import { openProjectDb, withTransaction } from '../../../src/worker/db/index.js';

const outDir = process.env.MAP_MARKER_E2E_CAPTURE;
const mapPath = fileURLToPath(new URL('../../../../stmc-map/二楼20261112.stcmx', import.meta.url));
const tempDir = await mkdtemp(join(tmpdir(), 'map-marker-t09-'));
app.setPath('userData', tempDir);
app.on('window-all-closed', () => {});
registerAppScheme();

async function seedProject() {
  const file = join(tempDir, '诸暨市图书馆.mapproject');
  let resolveJob;
  const job = new Promise(resolve => { resolveJob = resolve; });
  const service = createProjectService({
    emit(event) { if (event.event === 'job.result') resolveJob(event); },
  });
  const request = async (name, params) => {
    const response = await service.dispatch(name, params);
    assert.ok(response.ok, JSON.stringify(response));
    return response.value;
  };
  try {
    const { sessionId } = await request('project.create', { path: file, name: '诸暨市图书馆' });
    await request('map.prepareImport', { sessionId, path: mapPath, name: '二楼', floorLabel: '2F' });
    const result = await job;
    assert.ok(result.ok, JSON.stringify(result));
    const { mapId, version: { versionId } } = await request('map.commitImport', {
      sessionId, previewId: result.value.previewId, mutationId: randomUUID(),
    });
    const scope = { sessionId, mapId, versionId };
    let revision = 0;
    const apply = async command => {
      const saved = await request('draft.apply', {
        ...scope, expectedRevision: revision, mutationId: randomUUID(), ...command,
      });
      revision = saved.revision;
    };
    const { snapshot } = await request('map.getVersion', scope);
    const shelf = snapshot.shelves.find(row => row.displayCode === 'S006');
    await apply({ kind: 'shelf.updateBusiness', shelfId: shelf.id, businessCode: '2F-006' });
    const filtered = snapshot.shelves.filter(row => !row.regionId &&
      !['S003', 'S004', 'S006'].includes(row.displayCode)).slice(-2);
    await apply({ kind: 'shelf.delete', shelfIds: filtered.map(row => row.id) });
    const protectedIds = new Set([shelf.id, ...filtered.map(row => row.id)]);
    const reviewed = snapshot.shelves.filter(row => !protectedIds.has(row.id) &&
      !['S003', 'S004'].includes(row.displayCode)).slice(0, 46);
    for (let i = 0; i < 10; i++) {
      const first = Math.floor(i * reviewed.length / 10);
      const last = Math.floor((i + 1) * reviewed.length / 10);
      await apply({ kind: 'shelf.review', shelfIds: reviewed.slice(first, last).map(row => row.id) });
    }
    assert.equal(revision, 12);
    await request('project.close', { sessionId });
    // Set the fixture's display version to match the prototype. Business operations above use the project service.
    const db = openProjectDb(file);
    try {
      withTransaction(db, () => {
        db.prepare('UPDATE map_versions SET version_no = 3 WHERE id = ?').run(versionId);
        db.prepare('UPDATE maps SET next_version_no = 4 WHERE id = ?').run(mapId);
      });
    } finally {
      db.close();
    }
    return file;
  } finally {
    await service.close();
  }
}

function captureContext(selectors) {
  const boxes = {};
  for (const selector of selectors) {
    const node = document.querySelector(selector);
    if (!node) continue;
    const { x, y, width, height } = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    boxes[selector] = {
      x, y, width, height, background: style.backgroundColor, size: style.fontSize,
      weight: style.fontWeight, color: style.color,
    };
  }
  return { dpr: devicePixelRatio, screen: [innerWidth, innerHeight], boxes,
    focused: document.activeElement?.id || document.activeElement?.getAttribute('data-display-code') };
}

async function capture() {
  const file = await seedProject();
  const errors = [];
  const desktop = await startDesktop({ show: false });
  app.on('web-contents-created', (_event, contents) => {
    contents.on('console-message', event => {
      if (event.level === 'error') errors.push(event.message);
    });
    contents.on('preload-error', (_event, path, error) => errors.push(path + ': ' + error.message));
  });
  try {
    await desktop.openLocalFile(file);
    const window = BrowserWindow.getAllWindows()[0];
    assert.deepEqual(window.getContentSize(), [1440, 900]);
    window.webContents.setZoomFactor(1);
    const js = (fn, ...args) => window.webContents.executeJavaScript(
      '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')', true,
    );
    const wait = async (fn, ...args) => {
      const until = Date.now() + 8000;
      while (Date.now() < until) {
        const value = await js(fn, ...args);
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      throw new Error('Condition timed out: ' + fn.toString() + ' ' + JSON.stringify(args) +
        ' Console: ' + errors.join(' | ') + '\n' + await js(() => document.body.innerText.slice(-1800)));
    };
    const visible = selector => {
      const node = document.querySelector(selector);
      return node && node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0;
    };
    const click = selector => js(selector => document.querySelector(selector).click(), selector);
    const key = (name, modifiers = {}) => js((name, modifiers) => {
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
        key: name, bubbles: true, cancelable: true, ...modifiers,
      }));
    }, name, modifiers);
    const mapContextMenu = code => js(async code => {
      const { workbench } = await import('/renderer/workbench/core/app.js');
      const { createViewTransform } = await import('/shared/map/index.js');
      const state = workbench.context();
      const canvas = document.querySelector('#map-canvas');
      const bounds = canvas.getBoundingClientRect();
      let point = [20, 140];
      if (code) {
        const shelf = state.snapshot.shelves.find(item => item.displayCode === code);
        const center = [0, 1].map(axis => (shelf.cornersGrid[0][axis] + shelf.cornersGrid[2][axis]) / 2);
        point = createViewTransform(state.parse, state.view).gridToScreen(center);
      }
      canvas.focus({ preventScroll: true });
      canvas.dispatchEvent(new MouseEvent('contextmenu', {
        clientX: bounds.x + point[0], clientY: bounds.y + point[1],
        button: 2, bubbles: true, cancelable: true,
      }));
    }, code);
    const center = () => js(async () => {
      const { workbench } = await import('/renderer/workbench/core/app.js');
      const { createViewTransform } = await import('/shared/map/index.js');
      const { parse, view, selectedIds } = workbench.context();
      const { width, height } = document.querySelector('#map-canvas').getBoundingClientRect();
      return { grid: createViewTransform(parse, view).screenToGrid([width / 2, height / 2]), selectedIds };
    });
    const assertCenter = async expected => {
      const actual = await center();
      assert.deepEqual(actual.selectedIds, expected.selectedIds);
      for (const [i, value] of actual.grid.entries()) assert.ok(Math.abs(value - expected.grid[i]) < 1e-6);
    };
    const data = {};
    const parts = ['#titlebar', '#toolbar', '#sidebar', '#viewport', '#inspector', '#statusbar',
      '#palette-layer', '#command-palette', '#editor-slot', "[data-editor='corners']",
      '#save-draft', '[data-display-code="S006"]', '[data-display-code="S006"] .pending',
      '.context-menu', '#side-content', '.side-ops', '[data-editor="batch"]'];
    async function save(board, selectors = parts) {
      const result = await js(captureContext, selectors);
      assert.equal(result.dpr, 1);
      assert.deepEqual(result.screen, [1440, 900]);
      const image = await window.capturePage();
      const png = image.toPNG();
      const raster = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
      assert.ok(raster.width === 1440 || raster.width === 2880);
      assert.equal(raster.height, raster.width * 900 / 1440);
      const filename = board + '.png';
      await writeFile(join(outDir, filename), png);
      data[board] = { ...result, screenshot: filename, raster,
        sha256: createHash('sha256').update(png).digest('hex') };
      return result.boxes;
    }
    function box(actual, expected) {
      assert.ok(actual, 'Missing box');
      for (const [key, value] of Object.entries(expected)) assert.equal(actual[key], value, key);
    }

    await wait(visible, '[data-display-code="S006"]');
    await click('[data-display-code="S006"]');
    await wait(visible, '[data-display-code="S006"].selected');
    await js(() => document.querySelector('[data-display-code="S006"]').dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true }),
    ));
    await click('#zoom-value');
    await wait(() => document.getElementById('zoom-value').textContent === '100%');
    const base = await save('02');
    box(base['#titlebar'], { x: 0, y: 0, width: 1440, height: 40 });
    box(base['#toolbar'], { x: 0, y: 40, width: 1440, height: 62 });
    box(base['#sidebar'], { x: 0, y: 102, width: 214, height: 764 });
    box(base['#viewport'], { x: 214, y: 102, width: 904, height: 764 });
    box(base['#inspector'], { x: 1118, y: 102, width: 322, height: 764 });
    box(base['#statusbar'], { x: 0, y: 866, width: 1440, height: 34 });
    box(base['#save-draft'], { background: 'rgb(117, 228, 194)' });
    assert.equal(await js(() => document.querySelectorAll('#publish, #version').length), 0);
    box(base['[data-display-code="S006"]'], { background: 'rgb(32, 59, 57)', height: 31 });
    box(base['[data-display-code="S006"] .pending'], { color: 'rgb(244, 191, 116)' });
    const originalCenter = await center();

    await click('#toggle-sidebar');
    await wait(() => document.querySelector('#sidebar').getBoundingClientRect().width === 50);
    const handle = await js(() => {
      const { x, y, width } = document.getElementById('resize-inspector').getBoundingClientRect();
      return { x: Math.round(x + width / 2), y: Math.round(y + 280) };
    });
    window.webContents.sendInputEvent({ type: 'mouseDown', ...handle, button: 'left', clickCount: 1 });
    window.webContents.sendInputEvent({ type: 'mouseMove', x: 1038, y: handle.y, modifiers: ['leftButtonDown'] });
    window.webContents.sendInputEvent({ type: 'mouseUp', x: 1038, y: handle.y, button: 'left', clickCount: 1 });
    await wait(() => document.querySelector('#inspector').getBoundingClientRect().width === 402);
    const collapsed = await save('18');
    box(collapsed['#sidebar'], { x: 0, y: 102, width: 50, height: 764 });
    box(collapsed['#viewport'], { x: 50, y: 102, width: 988, height: 764 });
    box(collapsed['#inspector'], { x: 1038, y: 102, width: 402, height: 764 });
    await assertCenter(originalCenter);

    await click('#toggle-sidebar');
    await js(() => document.getElementById('resize-inspector').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    await wait(() => document.querySelector('#inspector').getBoundingClientRect().width === 322);
    window.setContentSize(900, 720);
    await wait(() => innerWidth === 900 && document.querySelector('#sidebar').getBoundingClientRect().width === 50);
    await assertCenter(originalCenter);
    window.setContentSize(1440, 900);
    await wait(() => innerWidth === 1440 && document.querySelector('#sidebar').getBoundingClientRect().width === 214);
    await assertCenter(originalCenter);
    await js(() => {
      const trigger = document.getElementById('palette-trigger');
      trigger.focus();
      trigger.click();
    });
    await wait(visible, '#command-palette');
    const palette = await save('12');
    box(palette['#palette-layer'], { x: 0, y: 102, width: 1440, height: 764 });
    box(palette['#command-palette'], { x: 390, y: 158, width: 660, height: 548 });
    await js(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape', bubbles: true, cancelable: true,
    })));
    await wait(() => document.activeElement?.id === 'palette-trigger');

    await js(() => {
      const row = document.querySelector('[data-display-code="S006"]');
      row.focus();
      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true }));
    });
    await wait(visible, "[data-editor='corners']");
    const corners = await save('10');
    const editor = corners["[data-editor='corners']"];
    const { x, y, width, height } = corners['#viewport'];
    assert.ok(editor.x >= x && editor.y >= y && editor.x + editor.width <= x + width &&
      editor.y + editor.height <= y + height, JSON.stringify({ editor, viewport: corners['#viewport'] }));
    assert.ok(editor.x + editor.width <= corners['#inspector'].x);
    await wait(visible, '[data-display-code="S006"].selected');
    await key('Escape');
    await wait(() => !document.querySelector('[data-editor]'));

    await mapContextMenu('S006');
    await wait(visible, '.context-menu [data-command-item="shelf.editCorners"]');
    await save('13');
    await key('Escape');
    await wait(() => document.activeElement.id === 'map-canvas');
    await mapContextMenu();
    await wait(visible, '.context-menu [data-command-item="region.newAt"]');
    await save('14');
    await key('Escape');

    await click('[data-display-code="S006"]');
    await js(() => document.querySelector('[data-display-code="S005"]').dispatchEvent(
      new MouseEvent('click', { ctrlKey: true, bubbles: true }),
    ));
    await mapContextMenu('S006');
    await wait(visible, '.context-menu [data-command-item="shelf.batch"]');
    assert.equal(await js(() => document.querySelectorAll('.shelf-row.selected').length), 2);
    await save('15');
    await click('.context-menu [data-command-item="shelf.batch"]');
    await wait(visible, '[data-editor="batch"]');
    const batch = await save('09');
    const batchBox = batch['[data-editor="batch"]'];
    assert.ok(batchBox.x >= batch['#viewport'].x && batchBox.x + batchBox.width <= batch['#inspector'].x);
    assert.ok(batchBox.y >= batch['#viewport'].y && batchBox.y + batchBox.height <=
      batch['#viewport'].y + batch['#viewport'].height);
    await key('Escape');
    await wait(() => !document.querySelector('[data-editor]'));

    await click('[data-panel="tools"]');
    await wait(() => document.querySelector('#side-content').textContent.includes('识别与校验'));
    await save('17');
    await click('[data-panel="operations"]');
    await wait(visible, '.side-ops .current');
    await save('19');

    await click('[data-display-code="S006"]');
    await js(() => document.querySelector('[data-display-code="S006"]').focus());
    await wait(() => document.activeElement?.dataset.displayCode === 'S006');
    await key('F10', { shiftKey: true });
    await wait(visible, '.context-menu [data-command-item="shelf.editBusiness"]');
    await save('24');
    await key('Escape');
    await wait(() => document.activeElement?.dataset.displayCode === 'S006');
    assert.deepEqual(errors, []);
    await writeFile(join(outDir, 'capture.json'), JSON.stringify({
      reference: 'design/desk-version.pen and design/review/原型高保真对照表-20261203.md',
      ui: 'in-app workbench capture; native window controls outside screenshot',
      fixture: '诸暨市图书馆 / 二楼 / 已保存 / 修订 12 / S006',
      platform: process.platform, architecture: process.arch,
      electron: process.versions.electron,
      observed: data, errors,
    }, null, 2) + '\n');
    console.log(JSON.stringify({ boards: Object.keys(data), errors }));
  } finally {
    await desktop.dispose();
  }
}

async function main() {
  await app.whenReady();
  try {
    await capture();
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
void main().then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
