import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  COMMAND_REASONS, commandState, createCommandController, createSaveController, handleWorkbenchKey,
  isTextEditing, menuCommands, openCommandList, placeMenu, reviewNextQueue, searchCommands,
} from '../../src/renderer/commands/index.js';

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
  const region = menuCommands(context, { surface: 'canvas', regionId: 'r1' });
  assert.equal(choice(region, 'region.png').target.regionId, 'r1');
  const point = [11.3, 12.4];
  const blank = menuCommands(context, { surface: 'canvas', gridPoint: point });
  point[0] = 99;
  assert.deepEqual(choice(blank, 'map.copyWorldPoint').target.gridPoint, [11.3, 12.4]);
  assert.equal(commandState('shelf.merge', workbench()).reason, COMMAND_REASONS.twoShelves);
  assert.equal(commandState('shelf.editCorners', workbench({ editor: {} })).reason, COMMAND_REASONS.preview);
});

test('按动作名和两类编号检索，执行前重验所选版本与书架', () => {
  let context = workbench({ selectedIds: ['s7'] });
  const calls = [];
  const disabled = [];
  const controller = createCommandController({
    getContext: () => context,
    handlers: { 'shelf.editBusiness': target => calls.push(target.shelfId) },
    onDisabled: reason => disabled.push(reason),
  });
  assert.ok(choice(searchCommands('编辑四角', context), 'shelf.editCorners'));
  for (const query of ['S006', '2f-006', '２Ｆ－００６']) {
    const found = choice(searchCommands(query, context), 'shelf.editBusiness');
    assert.equal(found.objectLabel, 'S006 · 2F-006');
    controller.run(found);
  }
  assert.deepEqual(calls, ['s6', 's6', 's6']);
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
  assert.match(messages.at(-1), /当前草稿已保存 · 修订 13/);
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
  assert.equal(feedback.includes('草稿已保存 · 修订 15'), false);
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
