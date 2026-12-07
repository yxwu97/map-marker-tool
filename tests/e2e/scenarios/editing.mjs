import assert from 'node:assert/strict';
import { app, utilityProcess } from 'electron';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { checkDesktopFunctions } from './desktop-functions.mjs';
const root = process.cwd();
const folder = process.env.MAP_MARKER_E2E_CAPTURE;
const { startDesktop } = await import(pathToFileURL(join(root, 'src/main/desktop.js')).href);
const { registerAppScheme } = await import(pathToFileURL(join(root, 'src/main/app-protocol.js')).href);
registerAppScheme();
app.on('window-all-closed', () => {});
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.setPath('userData', join(folder, 'profile'));
app.setPath('documents', folder);
const mapPath = join(root, '../stmc-map/二楼20261112.stcmx');
const projectPath = join(folder, '地图标注项目', '馆二楼.mapproject');
const sketchPath = join(folder, '第二层.stcm');
const pairs = {dimension_width:128,dimension_height:100,origin_x:0,origin_y:0,resolution_x:0.05,resolution_y:0.05,floor:3};
const binaryFields = Object.entries(pairs).map(([key,value]) => {
  const k=Buffer.from(key), v=Buffer.from(String(value)), out=Buffer.alloc(4+k.length+v.length);
  out.writeUInt16LE(k.length);k.copy(out,2);out.writeUInt16LE(v.length,2+k.length);v.copy(out,4+k.length);return out;
});
await writeFile(sketchPath,Buffer.concat([Buffer.from('STCM'),...binaryFields,Buffer.from('vnd.slamtec.map-layer/vnd.grid-map+binary\0explore'),Buffer.alloc(128*100)]));
const selections = [mapPath, sketchPath, projectPath];
const destinations = [];
let dropNextWrite = false;
let lostRevision;
let droppedRequest;

function forkWorker() {
  const child = utilityProcess.fork(join(root, 'src/worker/project/utility.js'));
  return {
    on(event, listener) {
      child.on(event, message => {
        if (event === 'message' && message.type === 'result' &&
            message.requestId === droppedRequest && message.ok) {
          droppedRequest = undefined;
          lostRevision = message.value.revision;
          child.kill();
          return;
        }
        listener(message);
      });
    },
    postMessage(message) {
      if (message.method === 'draft.apply' && dropNextWrite) {
        dropNextWrite = false;
        droppedRequest = message.requestId;
      }
      child.postMessage(message);
    },
    kill: () => child.kill(),
  };
}

const details = '[data-shelf-details]';
const cornerEditor = '[data-editor=corners]';
const showCoordinates = '#canvas-tools [data-corner-toggle=showCornerCoordinates]';
const visible = selector => 'Boolean(document.querySelector(' + JSON.stringify(selector) + ')?.getClientRects().length)';
const rect = selector => 'document.querySelector(' + JSON.stringify(selector) + ').getBoundingClientRect().toJSON()';

async function dragPanel(ui, selector, delta) {
  const start = await ui.js(rect(selector));
  const heading = await ui.js(rect(selector + ' .floating-panel-header'));
  const x = Math.round(heading.x + 24);
  const y = Math.round(heading.y + heading.height / 2);
  await ui.pointer('mouseDown', x, y);
  await ui.pointer('mouseMove', x + delta[0], y + delta[1]);
  await ui.pointer('mouseUp', x + delta[0], y + delta[1]);
  const moved = await ui.js(rect(selector));
  assert.ok(Math.abs(moved.x - start.x - delta[0]) < 2, JSON.stringify({ start, moved, delta }));
  assert.ok(Math.abs(moved.y - start.y - delta[1]) < 2, JSON.stringify({ start, moved, delta }));
  assert.equal(moved.height, start.height);
}

async function checkFloatingPanels(ui) {
  const before = await ui.state();
  await ui.click(showCoordinates);
  await ui.wait(visible(details), '显示四角详情');
  const unchangedView = await ui.view();
  await dragPanel(ui, details, [-90, -85]);
  assert.deepEqual(await ui.view(), unchangedView);
  await ui.capture('四角与区域交互-地图四角详情');
  await ui.key('F2');
  await ui.wait(visible(cornerEditor), '详情开启时进入四角编辑');
  assert.equal(await ui.js(visible(details)), false);
  const editorView = await ui.view();
  const values = await ui.js("[...document.querySelectorAll('[data-editor=corners] input[data-corner]')].map(field => field.value)");
  const collapse = cornerEditor + ' [data-corner-collapse]';
  const expandedHeight = (await ui.js(rect(cornerEditor))).height;
  await ui.click(collapse);
  assert.equal(await ui.js(visible(cornerEditor + ' .corner-grid')), false);
  assert.ok((await ui.js(rect(cornerEditor))).height < expandedHeight);
  assert.match(await ui.js("document.querySelector('.corner-dimensions output').textContent"), /\d+ mm.*\d+\.\d+ m/);
  await ui.fill('[aria-label="长宽单位"]', 'm');
  await ui.js("document.querySelector('[aria-label=长宽单位]').dispatchEvent(new Event('change'))");
  assert.doesNotMatch(await ui.js("document.querySelector('.corner-dimensions output').textContent"), /mm/);
  await ui.click(collapse);
  assert.equal(await ui.js(visible(cornerEditor + ' .corner-grid')), true);
  await dragPanel(ui, cornerEditor, [-90, -85]);
  assert.deepEqual(await ui.view(), editorView);
  assert.deepEqual(await ui.js("[...document.querySelectorAll('[data-editor=corners] input[data-corner]')].map(field => field.value)"), values);
  await ui.capture('四角与区域交互-拖动四角编辑器');
  await ui.click('[aria-label="书架直角"]');
  await ui.click('[aria-label="X/Y 等值"]');
  await ui.click('[aria-label="对边/邻边平行"]');
  const [x0, y0] = await ui.cornerPosition();
  await ui.pointer('mouseDown', x0, y0);
  await ui.pointer('mouseMove', x0 + 5, y0);
  await ui.pointer('mouseUp', x0 + 5, y0);
  assert.notDeepEqual(await ui.js("[...document.querySelectorAll('[data-editor=corners] input[data-corner]')].map(field => field.value)"), values);
  assert.deepEqual(await ui.view(), editorView);
  await ui.fill('[data-corner=P1X]', String(Number(values[0]) + .02));
  await checkCornerSwitch(ui);
  await ui.click(cornerEditor + ' [aria-label=关闭]');
  await ui.wait(visible(details), '关闭编辑后恢复四角详情');
  assert.deepEqual(await ui.state(), before);
  assert.deepEqual(await ui.view(), unchangedView);
  await ui.resize(900, 720);
  await ui.wait('innerWidth === 900', '缩小 Electron 窗口');
  const close = details + ' [aria-label=关闭]';
  const accessible = '(() => { const viewport = ' + rect('#viewport') + '; const button = ' + rect(close) +
    '; return button.width > 0 && button.left >= viewport.left && button.right <= viewport.right &&' +
    ' button.top >= viewport.top && button.bottom <= viewport.bottom; })()';
  await ui.wait(accessible, '缩小窗口后关闭按钮可达');
  await ui.resize(1440, 900);
  await ui.wait('innerWidth === 1440', '恢复 Electron 窗口');
  await ui.click('#toggle-sidebar');
  await ui.wait(accessible, '左栏变化后关闭按钮可达');
  const handle = await ui.js(rect('#resize-inspector'));
  const x = Math.round(handle.x + handle.width / 2);
  const y = Math.round(handle.y + 220);
  await ui.pointer('mouseDown', x, y);
  await ui.pointer('mouseMove', x - 120, y);
  await ui.pointer('mouseUp', x - 120, y);
  assert.ok((await ui.js(rect('#inspector'))).width > 322);
  await ui.wait(accessible, '右栏变宽后关闭按钮可达');
  await ui.focus(close);
  await ui.activate();
  await ui.wait('!' + visible(details), '键盘关闭四角详情');
  assert.ok(await ui.js('document.activeElement.matches(' + JSON.stringify(showCoordinates) + ')'));
  assert.equal(await ui.js('document.activeElement.getAttribute("aria-pressed")'), 'false');
  const sidebar = await ui.js(rect('#sidebar'));
  if (sidebar.width === 50) await ui.click('#toggle-sidebar');
  await ui.js("document.querySelector('#resize-inspector').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))");
}

async function checkCornerSwitch(ui) {
  const title = code => `document.querySelector('[data-editor=corners] .floating-panel-header h2')?.textContent.includes('${code}')`;
  const dialog = text => `[...document.querySelectorAll('#modal-layer button')].find(button => button.textContent === '${text}')`;
  await ui.click('[data-display-code=S005]');
  await ui.wait(dialog('保存并切换'), '脏四角切换须处理修改');
  await ui.js(dialog('留在当前书架') + '.click()');
  assert.equal(await ui.js(title('S006')), true);
  await ui.click('[data-display-code=S005]');
  await ui.wait(dialog('放弃修改并切换'), '可放弃本次调整后切换');
  await ui.js(dialog('放弃修改并切换') + '.click()');
  await ui.wait(title('S005'), '确认切到其他书架');
  const point = await ui.shelfPosition('S006');
  await ui.pointer('mouseDown', ...point);
  await ui.pointer('mouseUp', ...point);
  await ui.wait(title('S006'), '干净状态从画布切回原书架');
  assert.equal(await ui.js("Boolean(document.querySelector('[data-editor=corners]'))"), true);
}

function inspectProjectCopy(path, versionId) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
    assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map(row => row.integrity_check), ['ok']);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const draft = db.prepare('SELECT revision, snapshot_json FROM map_versions WHERE id = ?').get(versionId);
    return {
      ...db.prepare('SELECT id, name FROM projects WHERE singleton = 1').get(),
      floors: db.prepare('SELECT id, name FROM maps ORDER BY id').all(),
      revision: draft.revision,
      businessCode: JSON.parse(draft.snapshot_json).shelves.find(shelf => shelf.displayCode === 'M002').businessCode,
    };
  } finally {
    db.close();
  }
}

async function checkSaveAs({ click, clickText, fill, js, key, wait, state, editing }) {
  const copyPath = join(folder, '另存副本.mapproject');
  const edit = async value => {
    await click('[data-display-code=M002] [data-row-menu]');
    await click('[data-command-item="shelf.editBusiness"]');
    await fill('[data-editor=business] [aria-label="业务编号"]', value);
  };
  const business = async () => (await state()).rows.find(shelf => shelf.code === 'M002').business;
  const view = () => js(`(async () => (${editing}).context().view)()`);
  selections.push(projectPath);
  await click('#open-project');
  await wait("document.querySelector('#map-name').textContent === '二楼'", '重新打开多层项目');
  await click('[data-map-id]:last-of-type');
  await wait("document.querySelector('#map-name').textContent === '实验楼层'", '另存前切到第二个楼层');
  await click('#inspector-tabs [data-tab="shelves"]');
  await wait(visible('[data-display-code=M002]'), '第二个楼层显示书架');
  await js(`(async () => (${editing}).updateView({ scale: 0.75, flipX: true }))()`);
  const originalView = await view();
  const originalScope = await js(`(async () => (${editing}).scope())()`);
  await edit('另存前编号');
  await key('S', { ctrlKey: true, shiftKey: true });
  await wait(visible('[aria-label="还有未确认编辑"]'), '快捷键检查未保存编辑');
  await clickText('继续编辑');
  assert.ok(await js(visible('[data-editor=business]')));
  destinations.push(copyPath);
  await click('#save-more');
  assert.ok(await js(visible('#menu-layer [data-command-item="draft.save"]')));
  await click('[data-command-item="project.saveAs"]');
  await wait(visible('[aria-label="还有未确认编辑"]'), '菜单另存检查未保存编辑');
  await clickText('完成并保存');
  await wait("document.querySelector('#document-title').textContent === '另存副本.mapproject' && document.querySelector('#map-name').textContent === '实验楼层'", '切换副本及原楼层');
  assert.equal(await js("document.querySelector('#project-name').textContent"), '另存副本');
  assert.notEqual(await js(`(async () => (${editing}).scope().sessionId)()`), originalScope.sessionId);
  assert.deepEqual(await view(), originalView);
  assert.equal(await business(), '另存前编号');
  await checkCopyIsolation({ click, clickText, edit, state, wait, business, copyPath, versionId: originalScope.versionId });
}

async function checkCopyIsolation({ click, clickText, edit, state, wait, business, copyPath, versionId }) {
  const source = inspectProjectCopy(projectPath, versionId);
  const copy = inspectProjectCopy(copyPath, versionId);
  assert.equal(source.name, '馆二楼');
  assert.equal(source.businessCode, '另存前编号');
  assert.deepEqual(copy, { ...source, name: '另存副本' });
  assert.equal(copy.floors.length, 2);
  const [originalFile, copyFile] = await Promise.all([readFile(projectPath), readFile(copyPath)]);
  const { revision } = await state();
  await edit('仅副本编号');
  await clickText('保存属性');
  await wait(`document.querySelector('#save-state').textContent.endsWith('修订 ${revision + 1}')`, '副本保存');
  assert.equal(await business(), '仅副本编号');
  await click('#back-to-hub');
  await wait("document.querySelector('#app').classList.contains('is-hub')", '核对缓存落盘后的另存文件');
  assert.deepEqual(await readFile(projectPath), originalFile);
  assert.notDeepEqual(await readFile(copyPath), copyFile);
  assert.deepEqual(inspectProjectCopy(copyPath, versionId), {
    ...copy, revision: revision + 1, businessCode: '仅副本编号',
  });
  console.log('AT04 Electron PASS：保存组合菜单、快捷键、未确认编辑、两楼层视角、SQLite 完整性与外键、后续仅写副本。');
}

app.whenReady().then(async () => {
  const desktop = await startDesktop({ show: false, forkWorker, nativeDialog: {
    showSaveDialog: async () => ({ canceled: false, filePath: destinations.shift() }),
    showOpenDialog: async () => ({ canceled: false, filePaths: [selections.shift()] }),
  } });
  try {
    const window = await desktop.openHub();
    const errors = [];
    window.webContents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
    const js = async src => {try{return await window.webContents.executeJavaScript(src);}catch(e){console.error('Failed renderer script',src,errors);throw e;}};
    const click = sel => js('document.querySelector('+JSON.stringify(sel)+').click()');
    const clickText = label => js('[...document.querySelectorAll("button")].find(n=>n.textContent.trim()==='+JSON.stringify(label)+' && n.getClientRects().length).click()');
    const fill = (selector, value) => js(`(() => {const field=document.querySelector(${JSON.stringify(selector)}); field.focus();field.value=${JSON.stringify(value)};field.dispatchEvent(new Event("input",{bubbles:true}));})()`);
    const key = (name, options = {}) => js(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", ${JSON.stringify({
      key: name, bubbles: true, cancelable: true, ...options,
    })}))`);
    const capture = async board => {
      await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      const png = await window.webContents.capturePage();
      assert.deepEqual(png.getSize(), { width: 1440, height: 900 });
      await writeFile(join(folder, board + '.png'), png.toPNG());
    };
    const editing = '(await import("mapmarker://app/renderer/workbench/core/app.js")).workbench';
    async function state() { return js(`(async()=>{const app=${editing};const state=app.context();return {version:state.version?.versionLabel,revision:state.revision,rows:state.snapshot?.shelves?.map(s=>({id:s.id,code:s.displayCode,business:s.businessCode,points:s.cornersGrid,life:s.lifecycle})),cursor:state.operationCursor,grid:state.grid?.length};})()`); }
    async function wait(expr, label) {
      for (let i=0;i<300;i++) { if (await js(expr)) return; await new Promise(resolve=>setTimeout(resolve,35)); }
      throw new Error(label + ': ' + (await js('document.body.innerText')).slice(-2000) + '\\n' + errors.join(' | '));
    }
    async function pointer(type, x, y) {
      window.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1,
        ...(type === 'mouseMove' ? { modifiers: ['leftButtonDown'] } : {}) });
      await new Promise(resolve => setTimeout(resolve, 55));
    }
    await wait('Boolean(document.querySelector("#new-project"))', 'project center');
    await capture('01');
    await click('#new-project');
    await fill('[aria-label="项目名称"]','馆二楼');
    await clickText('创建项目');
    await wait('!document.querySelector("#app").classList.contains("is-hub")', 'create project');
    await click('#first-import');
    await fill('[aria-label="地图名称"]','二楼');
    await clickText('选择底图…');
    await wait('[...document.querySelectorAll("button")].some(n=>n.textContent==="确认导入底图"&&!n.disabled)', 'parse map');
    await clickText('确认导入底图');
    await wait('document.querySelector("[data-display-code=S006]")', 'render imported rows');
    const before = await state();
    assert.equal(before.rows.length, 66);
    assert.equal(before.grid, 919*1909);
    await js(`(async () => {
      const app = ${editing};
      const { createViewTransform } = await import('/shared/map/index.js');
      const canvas = document.querySelector('#map-canvas');
      const bounds = canvas.getBoundingClientRect();
      const point = [225, 245];
      const atPointer = () => {
        const context = app.context();
        return createViewTransform(context.parse, context.view).screenToGrid(point);
      };
      const before = atPointer();
      canvas.dispatchEvent(new WheelEvent('wheel', {
        clientX: bounds.left + point[0], clientY: bounds.top + point[1],
        deltaY: -68, bubbles: true, cancelable: true,
      }));
      const changed = atPointer();
      if (changed.some((number, index) => Math.abs(number - before[index]) > 1e-6)) {
        throw new Error('光标锚定缩放移动了对应栅格坐标');
      }
    })()`);
    await click('[data-display-code="S006"]');
    await js('document.querySelector("[data-display-code=S005]").dispatchEvent(new PointerEvent("pointerenter"))');
    assert.equal(await js('document.querySelector(".shelf-row.hovered").dataset.displayCode'), 'S005');
    assert.equal(await js('document.querySelector(".shelf-row.selected").dataset.displayCode'), 'S006');
    await js('document.querySelector("[data-display-code=S005]").dispatchEvent(new PointerEvent("pointerleave"))');
    await click('[data-display-code=S006] [data-row-menu]');
    await click('[data-command-item="shelf.editBusiness"]');
    await fill('[aria-label="业务编号"]','2F-006');
    await clickText('保存属性');
    await wait('document.querySelector("#save-state").textContent.includes("修订 1") && !document.querySelector("[data-editor]")', 'save shelf business code');
    assert.equal((await state()).rows.find(s=>s.code==='S006').business,'2F-006');
    assert.equal(await js('document.activeElement.closest("[data-shelf-id]")?.dataset.displayCode'),'S006');
    await click('#palette-trigger');
    await fill('[aria-label="搜索命令或对象"]','2F-006');
    await click('[data-command-item="shelf.locate"]');
    assert.equal(await js('document.querySelector(".shelf-row.selected").dataset.displayCode'),'S006');
    await checkFloatingPanels({
      js, click, fill, key, pointer, state, wait, capture,
      view: () => js('(async () => (' + editing + ').context().view)()'),
      cornerPosition: () => js('(async () => {' +
        'const { parse, view, snapshot, selectedIds } = (' + editing + ').context();' +
        'const { createViewTransform } = await import("/shared/map/index.js");' +
        'const corner = snapshot.shelves.find(shelf => shelf.id === selectedIds[0]).cornersGrid[0];' +
        'const [x, y] = createViewTransform(parse, view).gridToScreen(corner);' +
        'const box = document.querySelector("#map-canvas").getBoundingClientRect();' +
        'return [x + box.x, y + box.y].map(Math.round);' +
      '})()'),
      shelfPosition: code => js(`(async () => {
        const app = ${editing};
        const { parse, snapshot, editor } = app.context();
        const { createViewTransform } = await import('/shared/map/index.js');
        const { quadCenter } = await import('/shared/annotations/index.js');
        const { hitTestMap, hitTestCorner } = await import('/renderer/canvas/index.js');
        const shelf = snapshot.shelves.find(shelf => shelf.displayCode === ${JSON.stringify(code)});
        const center = quadCenter(shelf.cornersGrid);
        app.locatePoint(center);
        const { view: initial } = app.context();
        const canvas = document.querySelector('#map-canvas');
        const box = canvas.getBoundingClientRect();
        for (const [dx, dy] of [[0, 0], [-170, -140], [120, -150], [-170, 120]]) {
          app.updateView({ panX: initial.panX + dx, panY: initial.panY + dy }, { persist: false });
          const state = app.context();
          const point = createViewTransform(parse, state.view).gridToScreen(center);
          const screen = [point[0] + box.x, point[1] + box.y].map(Math.round);
          const pixel = [screen[0] - box.x, screen[1] - box.y];
          if (document.elementFromPoint(...screen) === canvas && hitTestMap(pixel, state).id === shelf.id &&
              !hitTestCorner(pixel, { parse, view: state.view, corners: editor.frameCorners })) return screen;
        }
        throw new Error('找不到未被面板遮挡的书架内部点击位置：' + shelf.displayCode);
      })()`),
      resize: (width, height) => window.setContentSize(width, height),
      focus: selector => {
        window.webContents.focus();
        return js('document.querySelector(' + JSON.stringify(selector) + ').focus()');
      },
      activate: () => {
        window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
        window.webContents.sendInputEvent({ type: 'char', keyCode: ' ' });
        window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
      },
    });
    await key('F2');
    await wait('Boolean(document.querySelector("[data-editor=corners]"))', 'open F2 editor');
    const points = before.rows.find(s=>s.code==='S006').points;
    await fill('[data-corner=P1X]', '');
    await key('s', { ctrlKey: true });
    assert.equal((await state()).revision, 1);
    assert.ok(await js('document.querySelector("[data-editor=corners]")'));
    const target = await js('(async () => {' +
      'const { parse, version } = (' + editing + ').context();' +
      'return parse.originM[0] + (' + points[0][0] + ' + .125) * parse.resolutionM[0] + version.calibration.offsetM.x;' +
    '})()');
    await fill('[data-corner=P1X]', String(target));
    dropNextWrite = true;
    await key('s', { ctrlKey: true });
    await wait('document.querySelector("#save-state").textContent.includes("保存失败")', 'wait for lost committed response');
    assert.equal(lostRevision, 2);
    await click('#save-draft');
    await wait('document.querySelector("#save-state").textContent.includes("修订 2") && !document.querySelector("[data-editor]")', 'save corners');
    const after = (await state()).rows.find(s=>s.code==='S006').points;
    assert.ok(Math.abs(after[0][0] - points[0][0] - .125) < 1e-10);
    assert.equal(after[0][1], points[0][1]);
    assert.deepEqual(after.slice(1),points.slice(1));
    await click('[data-command="draft.undo"]');
    await wait('document.querySelector("#save-state").textContent.includes("修订 3")', 'undo');
    assert.deepEqual((await state()).rows.find(s=>s.code==='S006').points,points);
    await click('[data-command="draft.redo"]');
    await wait('document.querySelector("#save-state").textContent.includes("修订 4")', 'redo');
    assert.deepEqual((await state()).rows.find(s=>s.code==='S006').points,after);
    await click('.side-import');
    await fill('[aria-label="地图名称"]','实验楼层');
    await clickText('选择底图…');
    await wait('[...document.querySelectorAll("button")].some(n=>n.textContent==="确认导入底图"&&!n.disabled)', 'parse second map');
    await clickText('确认导入底图');
    await wait('document.querySelector("#map-name").textContent==="实验楼层"', 'second floor');
    await click('[data-command="shelf.new"]');
    const canvasPoint = grid => js(`(async()=>{const app=${editing}, state=app.context();const {createViewTransform}= await import('mapmarker://app/shared/map/index.js');const p=createViewTransform(state.parse,state.view).gridToScreen(${JSON.stringify(grid)});const box=document.querySelector('#map-canvas').getBoundingClientRect();return [p[0]+box.x,p[1]+box.y].map(Math.round);})()`);
    async function mouse(type, grid) {
      const [x,y]=await canvasPoint(grid);
      window.webContents.sendInputEvent({type,x,y,button:'left',clickCount:1});
      await new Promise(resolve=>setTimeout(resolve,55));
    }
    async function tap(grid) { await mouse('mouseDown',grid); await mouse('mouseUp',grid); }
    const moment = n => wait('document.querySelector("#save-state").textContent.includes("修订 '+n+'") && !document.querySelector("[data-editor]")', 'revision '+n);
    await tap([14,75]);await tap([38,75]);await tap([20,68]);
    await clickText('确认基准并连续复制');
    await tap([26,53]);await tap([26,35]);await tap([26,20]);
    await js('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Backspace",bubbles:true}))');
    await clickText('确认添加');
    await moment(1);
    assert.equal((await state()).rows.length,3);
    await click('[data-display-code=M001]');
    await click(showCoordinates);
    assert.equal(await js("document.querySelector('[data-shelf-details]').textContent.split('未归区 · 点名待确认').length - 1"), 4);
    await key('F2');
    await wait(visible(cornerEditor), '未归区四角输入');
    const names = await js("[...document.querySelectorAll('[data-editor=corners] input[data-corner]')].map(field => field.getAttribute('aria-label'))");
    assert.equal(new Set(names).size, 8);
    assert.ok(names.every(name => /长边[一二].*(起端|末端)/.test(name)));
    await click(cornerEditor + ' [aria-label=关闭]');
    await click(showCoordinates);
    await key('Escape');
    await click('#canvas-footer [data-command="map.fit"]');
    await mouse('mouseDown',[8,81]);await mouse('mouseMove',[44,27]);await mouse('mouseUp',[44,27]);
    assert.equal(await js('document.querySelectorAll(".shelf-row.selected").length'),3);
    await click('#palette-trigger');
    await fill('[aria-label="搜索命令或对象"]','成组排布');
    await click('[data-command-item="shelf.layout"]');
    await clickText('中心对齐');
    await click('[data-editor=layout] summary');
    await fill('[aria-label=净距]','specified');
    await fill('[aria-label="指定净距（米）"]','0.5');
    await clickText('应用排布');
    await moment(2);
    await click('[data-command="region.new"]');
    await tap([4,90]);await tap([75,90]);await tap([75,10]);await tap([4,10]);
    await clickText('保存区域');
    await wait('[...document.querySelectorAll("button")].some(n=>n.textContent==="确认并保存"&&n.getClientRects().length)', 'preview');
    await clickText('确认并保存');
    await moment(3);
    await click('#inspector-tabs [data-tab="regions"]');
    await click('.region-card');
    await click('[data-command="region.orderMenu"]');
    assert.equal(await js('document.querySelectorAll(\'#menu-layer [data-command-item][aria-disabled="true"]\').length'), 2);
    await key('Escape');
    assert.equal(await js('Boolean(document.querySelector(\'[aria-label="区域主轴"]\'))'), false);
    await click('[data-command="region.settings"]');
    await fill('[aria-label="区域主轴"]','row');
    await fill('[aria-label="区域名称"]', '阅览区');
    await clickText('预览编号并保存');
    await wait('[...document.querySelectorAll("#modal-layer button")].some(n=>n.textContent==="确认并保存")', 'preview');
    await click('#modal-layer .dialog-actions button:not(.primary)');
    assert.equal((await state()).revision, 3);
    assert.ok(await js('Boolean(document.querySelector("[data-editor=regionSettings]"))'));
    await clickText('预览编号并保存');
    await wait('[...document.querySelectorAll("button")].some(n=>n.textContent==="确认并保存"&&n.getClientRects().length)', 'preview');
    await clickText('确认并保存');
    await moment(4);
    assert.equal(await js(`(async()=>{const app=${editing};return app.context().snapshot.regions[0].rule.majorAxis})()`),'row');
    await capture('06');
    await click('#inspector-tabs [data-tab="shelves"]');
    await click('[data-display-code=M001]');
    await js('document.querySelector("[data-display-code=M002]").dispatchEvent(new MouseEvent("click",{ctrlKey:true,bubbles:true}))');
    await click('#palette-trigger');
    await fill('[aria-label="搜索命令或对象"]','合并两架');
    await click('[data-command-item="shelf.merge"]');
    await wait('Boolean(document.querySelector("[data-editor=merge]"))', 'merge editor rendered');
    assert.ok(await js(`(() => {
      const editor = document.querySelector('[data-editor=merge]').getBoundingClientRect();
      const canvas = document.querySelector('#viewport').getBoundingClientRect();
      return editor.left >= canvas.left && editor.right <= canvas.right &&
        editor.top >= canvas.top && editor.bottom <= canvas.bottom;
    })()`));
    await capture('11');
    await clickText('确认合并');
    await moment(5);
    assert.equal((await state()).rows.filter(s=>s.life==='merged').length,1);
    await js('(()=>{const filter=document.querySelector("[aria-label=按复核状态筛选]");filter.value="merged";filter.dispatchEvent(new Event("change",{bubbles:true}));})()');
    await click('.shelf-row [data-row-menu]');
    await clickText('确认恢复');
    await wait('[...document.querySelectorAll("button")].some(n=>n.textContent==="确认并保存"&&n.getClientRects().length)', 'preview');
    await clickText('确认并保存');
    await moment(6);
    assert.equal((await state()).rows.filter(s=>s.life==='active').length,3);
    await click('#back-to-hub');
    await wait('document.querySelector("#app").classList.contains("is-hub")','return hub');
    await click('#open-project');
    await wait('document.querySelector("#map-name").textContent==="二楼"','reopen saved project');
    assert.equal((await state()).revision,4);
    await click('[data-map-id]:last-of-type');
    await wait('document.querySelector("#map-name").textContent==="实验楼层"','reopen second floor');
    assert.equal((await state()).revision,6);
    await fill('[aria-label="按复核状态筛选"]', 'all');
    await js('document.querySelector("[aria-label=按复核状态筛选]").dispatchEvent(new Event("change", { bubbles:true }))');
    await wait('Boolean(document.querySelector("[data-display-code=M001] [data-row-menu]"))', 'active shelf filter');

    const deleteFirstShelf = async () => {
      await click('[data-display-code=M001] [data-row-menu]');
      await click('[data-command-item="shelf.delete"]');
      await clickText('移至已删除');
    };
    await deleteFirstShelf();
    await moment(7);
    assert.equal((await state()).rows.find(shelf => shelf.code === 'M001').life, 'deleted');
    await clickText('撤销删除');
    await moment(8);
    assert.equal((await state()).rows.find(shelf => shelf.code === 'M001').life, 'active');
    await deleteFirstShelf();
    await moment(9);
    const cursor = (await state()).cursor;
    assert.ok(await js('document.querySelector("[data-command=\\"draft.redo\\"]").disabled'));
    await js(`(() => {
      const filter = document.querySelector('[aria-label="按复核状态筛选"]');
      filter.value = 'deleted';
      filter.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await click('[data-display-code=M001] [data-row-menu]');
    await clickText('确认恢复');
    await wait('[...document.querySelectorAll("button")].some(n=>n.textContent==="确认并保存"&&n.getClientRects().length)', 'restore preview');
    await clickText('确认并保存');
    await moment(10);
    assert.equal((await state()).cursor, cursor + 1);
    assert.equal((await state()).rows.find(shelf => shelf.code === 'M001').life, 'active');

    const other = await desktop.openHub();
    await other.webContents.executeJavaScript(`(async () => {
      document.querySelector('#new-project').click();
      const field = document.querySelector('[aria-label="项目名称"]');
      field.value = '独立项目';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      const submit = document.querySelector('.modal-panel .primary');
      while (submit.disabled) await new Promise(resolve => setTimeout(resolve, 20));
      submit.click();
    })()`);
    let separate;
    for (let attempt = 0; attempt < 100; attempt++) {
      separate = await other.webContents.executeJavaScript(
        'window.mapMarker.project.current().then(reply => reply.value)',
      );
      if (separate?.sessionId) break;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.equal(separate?.project?.name, '独立项目');
    assert.deepEqual(separate.maps, []);
    assert.equal((await state()).revision, 10);

    const csvPaths = ['正向', '反向', '保存后'].map(stage => join(folder, stage + '-节点.csv'));
    destinations.push(...csvPaths);
    selections.push(projectPath, projectPath);
    await checkDesktopFunctions({ js, click, clickText, fill, wait, capture, mouse, folder, projectPath, csvPaths });
    await checkSaveAs({ click, clickText, fill, js, key, wait, state, editing });

    await writeFile(join(folder, '16.md'), [
      '# 画板 16 桌面交互规则',
      '',
      '- 以指针为锚进行滚轮缩放，对应格心坐标保持一致。',
      '- 悬停清单书架时画布目标同步，原选择保留。',
      '- 业务编号可在命令面板查找，行级编辑关闭后焦点回到原行。画板 12、24 复核 Esc 和 Shift+F10。',
      '- 活动四角预览通过 Ctrl+S 保存，非法输入保持原修订，未改坐标保留完整精度。',
      '- 实际项目后台在提交后、返回前中止，保存显示失败。顶栏重试保留同一修订和几何数据。',
      '- 删除提示立即撤销有效。已删清单可以走独立恢复预览。新写入截断重做分支。',
      '- 发布版只读提示与禁用状态由同次发布界面流程和 renderer-commands 单测复核。',
      '',
    ].join('\n'));
    assert.deepEqual(errors,[]);
    console.log('T09 Electron GUI smoke PASS: new project, original STCMX, 66 shelves, row menu business edit, focus return, command result, fractional F2 save, unchanged original points, undo/redo, second floor, three-point copy + Backspace, box selection, layout, row numbering, merge and restore, reopen');
  } finally { await desktop.dispose(); }
}).then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
