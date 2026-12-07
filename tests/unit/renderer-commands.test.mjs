import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  COMMAND_REASONS, commandState, createCommandController, createSaveController, handleWorkbenchKey,
  isTextEditing, menuCommands, openCommandList, placeMenu, reviewNextQueue, searchCommands,
} from '../../src/renderer/commands/index.js';
import { regionPreviewRows } from '../../src/renderer/workbench/core/region-preview.js';
import { formatShortcutForPlatform, paletteTriggerShortcutLabel } from '../../src/shared/platform-ui.js';

function workbench(overrides = {}) {
  return {
    sessionId: 'session', mapId: 'map', versionId: 'version', status: 'draft', readOnly: false,
    revision: 12, operationCursor: 3, operationCount: 4, selectedIds: ['s6'],
    snapshot: {
      shelves: [
        { id: 's6', displayCode: 'S006', businessCode: '2F-006', reviewState: 'pending', lifecycle: 'active' },
        { id: 's7', displayCode: 'S007', businessCode: null, reviewState: 'pending', lifecycle: 'active' },
        { id: 's8', displayCode: 'S008', businessCode: null, reviewState: 'reviewed', lifecycle: 'active' },
        { id: 's9', displayCode: 'S009', businessCode: '2F-009', reviewState: 'pending', lifecycle: 'deleted' },
        { id: 's10', displayCode: 'S010', businessCode: '2F-010', reviewState: 'pending', lifecycle: 'merged' },
      ],
      regions: [{ id: 'r1', displayCode: 'R001' }],
    },
    ...overrides,
  };
}

function key(key, options = {}) {
  return {
    key,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.propagationStopped = true; },
    ...options,
  };
}

const choice = (items, id) => items.find(item => item.id === id);

test('Windows 显示 Ctrl 快捷键，缺省和 macOS 保留原文案', () => {
  assert.equal(paletteTriggerShortcutLabel('win32'), 'Ctrl+K');
  assert.equal(paletteTriggerShortcutLabel('darwin'), '⌘ K');
  for (const [id, mac, windows] of [
    ['draft.save', '⌘S', 'Ctrl+S'], ['project.saveAs', '⌘⇧S', 'Ctrl+Shift+S'],
    ['draft.undo', '⌘Z', 'Ctrl+Z'], ['draft.redo', '⌘⇧Z', 'Ctrl+Y'], ['command.open', '⌘K', 'Ctrl+K'],
  ]) {
    assert.equal(commandState(id, workbench()).shortcut, mac + ' / ' + windows);
    assert.equal(commandState(id, workbench({ platform: 'darwin' })).shortcut, mac + ' / ' + windows);
    assert.equal(commandState(id, workbench({ platform: 'win32' })).shortcut, windows);
  }
  for (const label of ['F2', 'Enter', 'Esc', '当前', '双击']) {
    assert.equal(formatShortcutForPlatform(label, 'win32'), label);
  }
});

test('画布右键在空白、区域、单架和多选中提供两种模式并标注当前模式', () => {
  const context = workbench({ mode: 'pan' });
  const targets = [{}, { regionId: 'r1' }, { shelfId: 's6' }, { shelfId: 's7', multiple: true }];
  for (const { multiple, ...target } of targets) {
    const state = multiple ? { ...context, selectedIds: ['s6', 's7'] } : context;
    const menu = menuCommands(state, { surface: 'canvas', ...target });
    assert.equal(menu[0].id, 'map.selectionTool');
    assert.equal(menu[1].id, 'map.panTool');
    assert.equal(menu[1].shortcut, '当前');
    assert.ok(menu[0].enabled && menu[1].enabled);
  }
});

test('删图的项目作用域允许其他楼层、无版本地图及发布版，重验会话和目标', () => {
  const maps = [{ mapId: 'map' }, { mapId: 'pending' }];
  let context = workbench({ maps, status: 'published' });
  const entry = menuCommands(context, { surface: 'mapItem', mapId: 'pending' })[0];
  assert.equal(entry.enabled, true);
  assert.equal(commandState('map.delete', { ...context, readOnly: true }, entry.target).reason, COMMAND_REASONS.readOnlyFile);
  assert.equal(commandState('map.delete', { ...context, saveState: 'submitting' }, entry.target).reason, COMMAND_REASONS.submitting);
  const controller = createCommandController({ getContext: () => context, handlers: { 'map.delete': target => target.mapId } });
  context = { ...context, mapId: 'pending', versionId: undefined };
  assert.equal(controller.run(entry), 'pending');
  context = { ...context, maps: [] };
  assert.equal(controller.run(entry).reason, COMMAND_REASONS.mapItem);
  context = { ...context, sessionId: 'other', maps };
  assert.equal(controller.run(entry).reason, COMMAND_REASONS.stale);
});

test('已删除行仅对已删除对象开放恢复与清理，分析可用而辅助在发布版只读', () => {
  const context = workbench();
  const entries = menuCommands(context, { surface: 'deletedRow', shelfId: 's9' });
  assert.deepEqual(entries.map(entry => entry.id), ['shelf.restoreDeleted', 'shelf.purge']);
  assert.ok(entries.every(entry => entry.enabled));
  for (const { id } of entries) {
    assert.equal(commandState(id, context, { shelfId: 's10' }).reason, COMMAND_REASONS.deletedShelf);
    assert.equal(commandState(id, { ...context, readOnly: true }, { shelfId: 's9' }).reason, COMMAND_REASONS.readOnlyFile);
  }
  assert.equal(commandState('shelf.clearDeleted', { ...context, snapshot: { shelves: [] } }).reason, COMMAND_REASONS.noDeletedShelves);
  const published = { ...context, status: 'published', readOnly: true };
  assert.ok(menuCommands(published, { surface: 'analysis' }).every(entry => entry.enabled));
  assert.ok(menuCommands(published, { surface: 'auxiliary' }).every(entry => !entry.enabled));
});

test('画布、清单和命令面板共享目标与只读禁用原因', () => {
  for (const status of ['draft', 'published']) {
    const context = workbench({ status });
    const canvas = menuCommands(context, { surface: 'canvas', shelfId: 's6', regionId: 'r1' });
    const row = menuCommands(context, { surface: 'row', shelfId: 's6' });
    const palette = searchCommands('S006', context);
    for (const id of ['shelf.locate', 'shelf.editCorners', 'shelf.reviewNext']) {
      const chosen = [canvas, row, palette].map(items => choice(items, id));
      assert.equal(chosen[0].target.shelfId, 's6');
      assert.ok(chosen.every(item => item.enabled === chosen[0].enabled && item.reason === chosen[0].reason));
    }
    const expected = status === 'published' ? COMMAND_REASONS.readOnly : '';
    assert.equal(choice(row, 'shelf.editBusiness').reason, expected);
    assert.equal(choice(palette, 'shelf.editBusiness').reason, expected);
    assert.equal(choice(canvas, 'shelf.locate').label, '让书架居中');
    assert.equal(choice(row, 'shelf.locate').shortcut, '双击');
  }
});

test('右键优先书架，保留多选并按命中对象重建未选中的目标', () => {
  const context = workbench({ selectedIds: ['s6', 's7'] });
  const group = menuCommands(context, { surface: 'canvas', shelfId: 's7', regionId: 'r1' });
  assert.equal(choice(group, 'shelf.batchReview').label, '确认复核 2 架');
  assert.deepEqual(choice(group, 'shelf.merge').target.shelfIds, ['s6', 's7']);
  const newShelf = menuCommands(context, { surface: 'canvas', shelfId: 's8', regionId: 'r1' });
  assert.deepEqual(choice(newShelf, 'shelf.editCorners').target.shelfIds, ['s8']);
  assert.equal(choice(newShelf, 'shelf.copyBusiness').reason, COMMAND_REASONS.businessCode);
  assert.equal(choice(newShelf, 'tool.recognition'), undefined);
  const region = menuCommands(context, { surface: 'canvas', regionId: 'r1' });
  assert.equal(choice(region, 'region.png').target.regionId, 'r1');
  assert.deepEqual(choice(region, 'tool.recognition').target, { regionId: 'r1' });
  const point = [11.3, 12.4];
  const blank = menuCommands(context, { surface: 'canvas', gridPoint: point });
  point[0] = 99;
  assert.deepEqual(choice(blank, 'map.copyWorldPoint').target.gridPoint, [11.3, 12.4]);
  assert.equal(choice(blank, 'tool.recognition'), undefined);
  assert.equal(commandState('shelf.merge', workbench()).reason, COMMAND_REASONS.twoShelves);
  assert.equal(commandState('shelf.editCorners', workbench({ editor: {} })).reason, COMMAND_REASONS.preview);
});

test('单架菜单提供分节和复制，多选菜单仅对整组提供列数和平移旋转', () => {
  const singleOnly = ['shelf.removeSection', 'shelf.padSection', 'shelf.duplicate'];
  const shared = ['shelf.batchColumns', 'shelf.translate', 'shelf.rotate', 'shelf.calibrate'];
  for (const surface of ['row', 'canvas']) {
    const target = { surface, shelfId: 's6' };
    const single = menuCommands(workbench(), target);
    assert.ok([...singleOnly, ...shared].every(id => choice(single, id).enabled));
    assert.equal(choice(single, 'shelf.batchColumns').label, '设置列数…');
    const context = workbench({ selectedIds: ['s6', 's7'] });
    const multi = menuCommands(context, target);
    assert.ok(singleOnly.every(id => !choice(multi, id)));
    assert.equal(choice(multi, 'shelf.batchColumns').label, '批量设置列数…');
    assert.ok(shared.every(id => choice(multi, id).enabled));
    for (const id of shared) {
      assert.deepEqual(choice(multi, id).target.shelfIds, ['s6', 's7']);
      assert.equal(commandState(id, { ...context, status: 'published' }).reason, COMMAND_REASONS.readOnly);
    }
  }
});

test('区域卡片菜单使用命中的区域，保留全图与选框识别入口', () => {
  const context = workbench({ selectedRegionId: 'r1' });
  context.snapshot.regions.push({ id: 'r2', displayCode: 'R002' });
  const entries = menuCommands(context, { surface: 'region', regionId: 'r2' });
  assert.deepEqual(entries.map(item => item.id),
    ['tool.recognition', 'region.businessCode', 'region.boundary', 'region.layout', 'region.png']);
  assert.deepEqual(choice(entries, 'tool.recognition').target, { regionId: 'r2' });
  assert.deepEqual(menuCommands(context, { surface: 'region', regionId: 'old' }), []);
  assert.deepEqual(menuCommands(context, { surface: 'region' }), []);
  assert.deepEqual(commandState('tool.recognition', context).target, {});
  const boxCorners = [[1, 1], [1, 2], [3, 2], [3, 1]];
  assert.deepEqual(commandState('tool.recognition', context, { boxCorners }).target, { boxCorners });
  assert.equal(choice(menuCommands({ ...context, status: 'published' }, { surface: 'region', regionId: 'r2' }),
    'tool.recognition').enabled, true);
});

test('区域建区和整图重新划区从命令面板共享草稿与编辑约束', () => {
  const ids = ['s6', 's7'];
  const context = workbench({ selectedIds: ids });
  const menu = menuCommands(context, { surface: 'canvas', shelfId: 's7' });
  assert.deepEqual(choice(menu, 'region.fromSelection').target.shelfIds, ids);
  assert.ok(choice(menu, 'region.fromSelection').enabled);
  assert.ok(commandState('region.fromSelection', workbench()).enabled);
  assert.equal(commandState('region.fromSelection', workbench({ selectedIds: [] })).reason, COMMAND_REASONS.shelves);
  assert.equal(commandState('region.fromSelection', workbench({ selectedIds: ['s9'] })).reason, COMMAND_REASONS.shelves);
  for (const [id, label] of [
    ['region.fromSelection', '由所选书架建区'], ['region.regroup', '整图重新划区'],
  ]) {
    assert.ok(choice(searchCommands(label, context), id).enabled);
    for (const [state, reason] of [
      [{ status: 'published' }, COMMAND_REASONS.readOnly],
      [{ readOnly: true }, COMMAND_REASONS.readOnlyFile],
      [{ editor: {} }, COMMAND_REASONS.preview],
    ]) {
      assert.equal(commandState(id, workbench(state)).reason, reason);
    }
  }
});

test('区域入口要求有效目标，写入服从版本权限与编辑保存状态', () => {
  const commandIds = ['region.settings', 'region.businessCode', 'region.boundary', 'region.layout', 'region.orderMenu', 'region.remove'];
  const context = workbench({ selectedRegionId: 'r1' });
  for (const id of commandIds) {
    assert.equal(commandState(id, context).target.regionId, 'r1');
    assert.equal(commandState(id, context).enabled, true);
    for (const [patch, reason] of [
      [{ selectedRegionId: 'old' }, COMMAND_REASONS.region],
      [{ status: 'published' }, COMMAND_REASONS.readOnly],
      [{ readOnly: true }, COMMAND_REASONS.readOnlyFile],
      [{ editor: {} }, COMMAND_REASONS.preview],
      [{ saveState: 'submitting' }, COMMAND_REASONS.submitting],
    ]) {
      assert.equal(commandState(id, { ...context, ...patch }).reason, reason);
    }
  }
  for (const id of ['region.json', 'region.png']) {
    assert.equal(commandState(id, { ...context, status: 'published', readOnly: true }).enabled, true);
  }
});

test('命令面板以 B 面和有效列业务编号定位同一架，另存组合菜单和快捷键共用命令', () => {
  const context = workbench();
  Object.assign(context.snapshot.shelves[0], {
    businessCode: '010101001', businessCodeScheme: 'structured', faceConfig: { a: 4, b: 4 },
  });
  for (const query of ['010101002', '010101002003']) {
    assert.equal(choice(searchCommands(query, context), 'shelf.locate').target.shelfId, 's6');
  }
  assert.equal(choice(searchCommands('010101002005', context), 'shelf.locate'), undefined);
  assert.deepEqual(menuCommands(context, { surface: 'save' }).map(item => item.id), ['draft.save', 'project.saveAs']);
  assert.ok(commandState('project.saveAs', { ...context, readOnly: true }).enabled);
  const calls = [];
  const run = id => calls.push(id);
  assert.equal(handleWorkbenchKey(key('S', { metaKey: true, shiftKey: true }), { run }), true);
  assert.equal(handleWorkbenchKey(key('S', { ctrlKey: true, shiftKey: true }), { run, modal: true }), true);
  assert.deepEqual(calls, ['project.saveAs']);
});

test('区域顺序菜单根据当前目标和最新顺序禁用边界，锚点命令不列入命令面板', () => {
  const context = workbench({ selectedRegionId: 'r1' });
  const ordering = (state, regionId) => menuCommands(state, { surface: 'regionOrder', regionId })
    .map(entry => [entry.id, entry.target.regionId, entry.reason]);
  assert.deepEqual(ordering(context), [
    ['region.moveUp', 'r1', COMMAND_REASONS.firstRegion],
    ['region.moveDown', 'r1', COMMAND_REASONS.lastRegion],
  ]);
  context.snapshot.regions.push({ id: 'r2', displayCode: 'R002' }, { id: 'r3', displayCode: 'R003' });
  assert.deepEqual(ordering(context), [
    ['region.moveUp', 'r1', COMMAND_REASONS.firstRegion], ['region.moveDown', 'r1', ''],
  ]);
  assert.deepEqual(ordering(context, 'r2'), [['region.moveUp', 'r2', ''], ['region.moveDown', 'r2', '']]);
  assert.deepEqual(ordering({ ...context, selectedRegionId: 'r3' }), [
    ['region.moveUp', 'r3', ''], ['region.moveDown', 'r3', COMMAND_REASONS.lastRegion],
  ]);
  assert.deepEqual(ordering({ ...context, saveState: 'submitting' }, 'r2'), [
    ['region.moveUp', 'r2', COMMAND_REASONS.submitting], ['region.moveDown', 'r2', COMMAND_REASONS.submitting],
  ]);
  assert.equal(choice(searchCommands('', context), 'region.orderMenu'), undefined);
  assert.equal(choice(searchCommands('上移', context), 'region.moveUp').reason, COMMAND_REASONS.firstRegion);
});

test('区域预览显示沿用、新建与删除，空区没有点名变化也会列出', () => {
  const active = (id, regionId) => ({ id, lifecycle: 'active', regionId });
  const [kept, empty, unchanged, created] = ['原区', '空区', '未改区域', '新区'].map((name, i) =>
    ({ id: 'r' + i, displayCode: 'R00' + i, name }));
  const snapshot = {
    shelves: [active('s1', kept.id), active('s2', kept.id), active('s3', unchanged.id)],
    regions: [kept, empty, unchanged],
  };
  const changed = { shelves: [active('s1', created.id)], regions: [created], removedRegionIds: [empty.id] };
  assert.deepEqual(regionPreviewRows(snapshot, changed), [
    { action: '沿用', region: kept, beforeCount: 2, afterCount: 1 },
    { action: '新建', region: created, beforeCount: 0, afterCount: 1 },
    { action: '删除', region: empty, beforeCount: 0, afterCount: 0 },
  ]);
  assert.deepEqual(regionPreviewRows(snapshot, changed, true).map(item => item.region.id),
    [kept.id, unchanged.id, created.id, empty.id]);
});

test('按动作名和三类编号检索，执行前重验所选版本与书架', () => {
  const shelfLabels = { byShelf: new Map([['s6', { rackCode: '1区1架' }]]) };
  let context = workbench({ selectedIds: ['s7'], shelfLabels });
  const calls = [];
  const disabled = [];
  const controller = createCommandController({
    getContext: () => context,
    handlers: { 'shelf.editBusiness': target => calls.push(target.shelfId) },
    onDisabled: reason => disabled.push(reason),
  });
  assert.ok(choice(searchCommands('编辑四角', context), 'shelf.editCorners'));
  assert.equal(choice(searchCommands('书架坐标标准', context), 'shelf.calibrate').label, '书架坐标校准…');
  assert.equal(choice(searchCommands('保存', context), 'draft.save').label, '保存');
  assert.equal(choice(searchCommands('', context), 'draft.publish'), undefined);
  assert.equal(choice(searchCommands('', context), 'map.history'), undefined);
  for (const query of ['1区1架', '１区１架', 'S006', '2f-006', '２Ｆ－００６']) {
    const found = choice(searchCommands(query, context), 'shelf.editBusiness');
    assert.equal(found.objectLabel, '1区1架 · S006 · 2F-006');
    controller.run(found);
  }
  assert.deepEqual(calls, ['s6', 's6', 's6', 's6', 's6']);
  assert.deepEqual(searchCommands('2F-009', context), []);
  assert.deepEqual(searchCommands('S010', context), []);
  const before = choice(searchCommands('S006', context), 'shelf.editBusiness');
  context = { ...context, versionId: 'other' };
  assert.equal(controller.run(before).reason, COMMAND_REASONS.stale);
  context = workbench({ snapshot: { shelves: [] } });
  assert.equal(controller.run(before).reason, COMMAND_REASONS.oneShelf);
  assert.deepEqual(disabled, [COMMAND_REASONS.stale, COMMAND_REASONS.oneShelf]);
});

test('记录命令遵守操作游标，并以操作前可见顺序查找下一有效待复核书架', () => {
  const context = workbench({ visibleShelfIds: ['s7', 's6', 's8', 's9'] });
  assert.equal(commandState('draft.undo', context).enabled, true);
  assert.equal(commandState('draft.redo', context).enabled, true);
  assert.equal(commandState('draft.undo', { ...context, operationCursor: 0 }).reason, COMMAND_REASONS.noUndo);
  assert.equal(commandState('draft.redo', { ...context, operationCursor: 4 }).reason, COMMAND_REASONS.noRedo);
  assert.deepEqual(reviewNextQueue(context, 's6'), ['s7']);
});

test('保存草稿按钮与快捷键共享活动编辑器的确认与写入，提交中复用同一个承诺', async () => {
  let context = workbench({ editor: { mode: 'corners' } });
  const phases = [];
  const requests = [];
  const messages = [];
  let confirmations = 0;
  const save = createSaveController({
    getContext: () => context,
    confirmEditor(editor) {
      assert.equal(editor.mode, 'corners');
      confirmations++;
      return { command: { kind: 'shelf.updateGeometry', shelfId: 's6' } };
    },
    write(request) {
      requests.push(request);
      context = { ...context, revision: 13, editor: null };
      return { ok: true, value: { revision: 13 } };
    },
    makeMutationId: () => 'mutation-1',
    onState: ({ phase }) => phases.push(phase),
    onFeedback: message => messages.push(message),
  });
  const controller = createCommandController({
    getContext: () => ({ ...context, saveState: save.state.phase }),
    handlers: { 'draft.save': save.save },
  });
  const entry = choice(menuCommands(context, { surface: 'toolbar' }), 'draft.save');
  const clicked = controller.run(entry);
  let hotkeyResult;
  const event = key('s', { metaKey: true, target: { tagName: 'INPUT', type: 'number' } });
  assert.equal(handleWorkbenchKey(event, { run: id => { hotkeyResult = controller.run(id); } }), true);
  assert.equal(event.defaultPrevented, true);
  assert.equal(clicked, hotkeyResult);
  assert.equal(save.state.phase, 'submitting');
  assert.equal((await clicked).value.revision, 13);
  assert.equal(confirmations, 1);
  assert.deepEqual(requests, [{
    command: { kind: 'shelf.updateGeometry', shelfId: 's6' }, sessionId: 'session',
    mapId: 'map', versionId: 'version', expectedRevision: 12, mutationId: 'mutation-1',
  }]);
  assert.deepEqual(phases, ['submitting', 'saved']);
  assert.equal((await controller.run('draft.save')).alreadySaved, true);
  assert.equal(messages.at(-1), '当前已保存');
});

test('非法编辑先给出反馈，失败写入用同一 mutationId 和载荷重试', async () => {
  const context = workbench({ editor: { invalid: true } });
  const attempted = [];
  const feedback = [];
  let nextMutation = 0;
  const save = createSaveController({
    getContext: () => context,
    confirmEditor: () => ({ ok: false, message: '四角坐标无效。' }),
    write(request) {
      attempted.push(structuredClone(request));
      request.command.shelfId = 'changed';
      if (attempted.length === 1) throw new Error('后台应答断开');
      return { ok: true, value: { revision: 13 } };
    },
    makeMutationId: () => `mutation-${++nextMutation}`,
    onFeedback: message => feedback.push(message),
  });
  assert.equal((await save.save()).ok, false);
  assert.equal(save.state.phase, 'saved');
  assert.equal(attempted.length, 0);
  assert.equal(feedback[0], '四角坐标无效。');
  const request = { command: { kind: 'shelf.review', shelfId: 's6' } };
  assert.equal((await save.submit(request)).ok, false);
  assert.equal(save.state.phase, 'saveFailed');
  assert.match(feedback.at(-1), /后台应答断开/);
  request.command.shelfId = 's8';
  assert.equal((await save.save()).value.revision, 13);
  assert.equal(save.state.phase, 'saved');
  assert.equal(nextMutation, 1);
  assert.deepEqual(attempted[0], attempted[1]);
});

test('冲突后要求重新预览，切楼层丢弃旧写入回传的界面状态', async () => {
  let context = workbench();
  const feedback = [];
  const conflicts = [];
  let finish;
  const save = createSaveController({
    getContext: () => context,
    write: () => new Promise(resolve => { finish = resolve; }),
    makeMutationId: () => 'mutation',
    onFeedback: text => feedback.push(text),
    onConflict: (...args) => conflicts.push(args),
  });
  const request = { command: { kind: 'shelf.review', shelfId: 's6' } };
  const first = save.submit(request);
  await Promise.resolve();
  await Promise.resolve();
  finish({ ok: false, code: 'REVISION_CONFLICT', actualRevision: 14 });
  await first;
  assert.equal(save.state.phase, 'conflict');
  assert.equal(conflicts[0][1].command.shelfId, 's6');
  assert.equal((await save.save()).code, 'REVISION_CONFLICT');
  context = { ...context, revision: 14 };
  save.reset();
  const pending = save.submit(request);
  await Promise.resolve();
  await Promise.resolve();
  context = { ...context, mapId: 'other-map', versionId: 'other-version', revision: 0 };
  finish({ ok: true, value: { revision: 15 } });
  assert.equal((await pending).code, 'SESSION_EXPIRED');
  assert.deepEqual(save.state, { phase: 'saved', revision: 0 });
  assert.equal(feedback.includes('已保存'), false);
});

test('输入框保留编辑键，全局快捷键与 Shift+F10 打开统一入口', () => {
  const calls = [];
  const row = { shelfId: 's6', trigger: {} };
  const settings = {
    run: id => calls.push(id),
    getFocusedRow: () => row,
    openRowMenu: chosen => calls.push(chosen),
    getContext: () => workbench(),
  };
  const input = { tagName: 'INPUT', type: 'text' };
  for (const event of [key('z', { ctrlKey: true, target: input }), key('Enter', { target: input }), key('F2', { target: input })]) {
    assert.equal(handleWorkbenchKey(event, settings), false);
    assert.equal(event.defaultPrevented, undefined);
  }
  assert.equal(isTextEditing({ isContentEditable: true }), true);
  assert.equal(isTextEditing({ tagName: 'INPUT', type: 'checkbox' }), false);
  for (const event of [key('k', { ctrlKey: true }), key('F2'), key('Enter'), key('z', { metaKey: true, shiftKey: true }), key('F10', { shiftKey: true })]) {
    assert.equal(handleWorkbenchKey(event, settings), true);
  }
  assert.deepEqual(calls, ['command.open', 'shelf.editCorners', 'shelf.reviewNext', 'draft.redo', row]);
  assert.deepEqual(menuCommands(workbench(), { surface: 'row', shelfId: calls.at(-1).shelfId }),
    menuCommands(workbench(), { surface: 'row', shelfId: 's6' }));
  assert.equal(handleWorkbenchKey(key('s', { ctrlKey: true, repeat: true }), settings), true);
  assert.equal(calls.length, 5);
});

test('菜单先消费方向键与 Esc，关闭后还焦点，执行前关闭菜单让编辑器可接管焦点', () => {
  const events = [];
  const context = workbench();
  const entries = menuCommands(context, { surface: 'row', shelfId: 's6' });
  const trigger = { focus: options => events.push(['focus', options]) };
  const open = () => openCommandList({
    entries,
    trigger,
    run: entry => events.push(entry.id),
    close: () => events.push('close'),
  });
  const popup = open();
  const buttons = { popup, run: id => events.push(id), editorActive: true, cancelEditor: () => events.push('cancel') };
  assert.equal(handleWorkbenchKey(key('ArrowDown'), buttons), true);
  assert.equal(popup.activeIndex, 1);
  assert.equal(handleWorkbenchKey(key('Enter'), buttons), true);
  assert.deepEqual(events, ['close', ['focus', { preventScroll: true }], 'shelf.reviewNext']);
  assert.equal(handleWorkbenchKey(key('Escape'), { ...buttons, popup: open() }), true);
  assert.equal(events.at(-1)[0], 'focus');
  assert.equal(handleWorkbenchKey(key('Escape'), { ...buttons, popup: null }), true);
  assert.equal(events.at(-1), 'cancel');
  const modalSave = key('s', { ctrlKey: true });
  assert.equal(handleWorkbenchKey(modalSave, { ...buttons, popup: null, modal: true }), true);
  assert.equal(events.at(-1), 'cancel');
  assert.deepEqual(placeMenu([940, 690], { width: 220, height: 180 }, { left: 0, top: 0, right: 960, bottom: 720 }), {
    left: 720, top: 510, maxWidth: 960, maxHeight: 720,
  });
});
