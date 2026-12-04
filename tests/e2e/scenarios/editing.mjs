import assert from 'node:assert/strict';
import { app, utilityProcess } from 'electron';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const root = process.cwd();
const folder = process.env.MAP_MARKER_E2E_CAPTURE;
const { startDesktop } = await import(pathToFileURL(join(root, 'src/main/desktop.js')).href);
const { registerAppScheme } = await import(pathToFileURL(join(root, 'src/main/app-protocol.js')).href);
registerAppScheme();
app.on('window-all-closed', () => {});
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.setPath('userData', join(folder, 'profile'));
const mapPath = join(root, '../stmc-map/二楼20261112.stcmx');
const projectPath = join(folder, '楼层 项目.mapproject');
const emptyProjectPath = join(folder, '独立 项目.mapproject');
const sketchPath = join(folder, '第二层.stcm');
const pairs = {dimension_width:128,dimension_height:100,origin_x:0,origin_y:0,resolution_x:0.05,resolution_y:0.05,floor:3};
const binaryFields = Object.entries(pairs).map(([key,value]) => {
  const k=Buffer.from(key), v=Buffer.from(String(value)), out=Buffer.alloc(4+k.length+v.length);
  out.writeUInt16LE(k.length);k.copy(out,2);out.writeUInt16LE(v.length,2+k.length);v.copy(out,4+k.length);return out;
});
await writeFile(sketchPath,Buffer.concat([Buffer.from('STCM'),...binaryFields,Buffer.from('vnd.slamtec.map-layer/vnd.grid-map+binary\0explore'),Buffer.alloc(128*100)]));
const selections = [mapPath, sketchPath, projectPath];
const destinations = [projectPath, emptyProjectPath];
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
    await wait('Boolean(document.querySelector("#new-project"))', 'project center');
    await capture('01');
    await click('#new-project');
    await fill('[aria-label="项目名称"]','馆二楼');
    await clickText('选择位置并创建…');
    await wait('!document.querySelector("#app").classList.contains("is-hub")', 'create project');
    await click('#first-import');
    await fill('[aria-label="地图名称"]','二楼');
    await clickText('选择底图…');
    await wait('[...document.querySelectorAll("button")].some(n=>n.textContent==="导入并创建草稿"&&!n.disabled)', 'parse map');
    await clickText('导入并创建草稿');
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
    await key('F2');
    await wait('Boolean(document.querySelector("[data-editor=corners]"))', 'open F2 editor');
    const points = before.rows.find(s=>s.code==='S006').points;
    await fill('[data-corner=P1X]', '');
    await key('s', { ctrlKey: true });
    assert.equal((await state()).revision, 1);
    assert.ok(await js('document.querySelector("[data-editor=corners]")'));
    await fill('[data-corner=P1X]',String(points[0][0] + .125));
    dropNextWrite = true;
    await key('s', { ctrlKey: true });
    await wait('document.querySelector("#save-state").textContent.includes("保存失败")', 'wait for lost committed response');
    assert.equal(lostRevision, 2);
    await click('#save-draft');
    await wait('document.querySelector("#save-state").textContent.includes("修订 2") && !document.querySelector("[data-editor]")', 'save corners');
    const after = (await state()).rows.find(s=>s.code==='S006').points;
    assert.equal(after[0][0], points[0][0]+.125);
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
    await wait('[...document.querySelectorAll("button")].some(n=>n.textContent==="导入并创建草稿"&&!n.disabled)', 'parse second map');
    await clickText('导入并创建草稿');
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
    await clickText('加入草稿');
    await moment(1);
    assert.equal((await state()).rows.length,3);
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
    await fill('[aria-label="区域主轴"]','row');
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
      document.querySelector('.modal-panel .primary').click();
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
