import { centerMapOn, DEFAULT_MAP_VIEW, mapPointer } from '../../../canvas/index.js';
import { withRasterDelta } from '../../../../shared/map/index.js';
import { button, element, field, input, select } from '../../core/dom.js';
import {
  applyAndClose, discardPreview, draftBase, draftCommit, isCurrent, makePage, mountPreview,
  numberField, viewSettings,
} from './page.js';

const displayChoices = [
  ['engineering', '工程模式'], ['standard', '标准'], ['inverted', '反相'], ['raw', '原始灰度'],
];

export function mountDisplay(options) {
  const { workbench, close, context } = options;
  const page = makePage(options, {
    id: 'display', title: '显示设置', detail: '预览旋转、镜像和色彩，应用后保存本机显示偏好。',
    previewTitle: '实时显示预览', action: '应用显示设置',
  });
  const preview = mountPreview(page.preview, context);
  const original = viewSettings({ ...DEFAULT_MAP_VIEW, ...context.view });
  let settings = { ...original };
  let pending;
  const scheme = select('色彩模式', displayChoices, original.colorScheme);
  const flipY = input('上下翻转', { type: 'checkbox' });
  const flipX = input('左右镜像', { type: 'checkbox' });
  const rotation = element('output', { className: 'tool-rotation', 'aria-label': '当前显示旋转' });
  const checkbox = (text, control) => element('label', { className: 'tool-check' }, control, text);

  function update(patch) {
    settings = { ...settings, ...patch };
    scheme.value = settings.colorScheme;
    flipY.checked = settings.flipY;
    flipX.checked = settings.flipX;
    rotation.value = settings.rotation + '°';
    preview.setLayers({ settings });
  }
  const turn = degrees => update({ rotation: (settings.rotation + degrees + 360) % 360 });
  scheme.addEventListener('change', () => update({ colorScheme: scheme.value }));
  flipY.addEventListener('change', () => update({ flipY: flipY.checked }));
  flipX.addEventListener('change', () => update({ flipX: flipX.checked }));
  page.controls.append(field('色彩模式', scheme),
    element('div', { className: 'field' }, element('span', {}, '翻转与镜像'),
      element('div', { className: 'tool-check-group' }, checkbox('上下翻转', flipY), checkbox('左右镜像', flipX))),
    element('div', { className: 'field' }, element('span', {}, '显示旋转'),
      element('div', { className: 'tool-stepper' },
        button('左转 90°', () => turn(-90)), rotation, button('右转 90°', () => turn(90)))),
    button('恢复默认显示', () => update(viewSettings(DEFAULT_MAP_VIEW)), { className: 'tool-control-action' }));
  page.preview.append(element('p', { className: 'tool-preview-note' }, '显示调整不会进入标注操作记录。'));
  update({});

  function save() {
    if (pending) return pending;
    if (!isCurrent(workbench, context)) return Promise.resolve({ ok: false, message: '已切换到其他地图版本。' });
    page.setCommitting(true);
    pending = (async () => {
      const before = workbench.context().view;
      const { viewport, parse } = context;
      let next = { ...before, ...settings };
      if (viewport.width && viewport.height) {
        const point = mapPointer([viewport.width / 2, viewport.height / 2], { parse, view: before }).gridXY;
        next = centerMapOn(parse, next, point, viewport);
      }
      await workbench.updateView(next, { persist: false });
      const result = await workbench.persistView();
      if (!result.ok) {
        if (isCurrent(workbench, context)) await workbench.updateView(before, { persist: false });
        page.report(result.message, 'error');
      } else {
        page.report('显示设置已保存。');
      }
      return result;
    })().finally(() => {
      pending = null;
      page.setCommitting(false);
    });
    return pending;
  }

  // Display previews have a separate apply entry. Global draft save stays a draft action.
  applyAndClose(page, save, workbench, close, '已应用显示设置。');
  return { dispose() { preview.dispose(); page.dispose(); } };
}

export function mountAlignment(options) {
  const { workbench, close, context } = options;
  const page = makePage(options, {
    id: 'raster', title: '栅格对齐', detail: '按字节微调底图读取位置，核对底图与标注叠图后再应用。',
    previewTitle: '底图与标注叠加预览', action: '应用栅格偏移', writable: true,
  });
  const preview = mountPreview(page.preview, context);
  const original = context.parse;
  const name = context.version.asset.fileName ?? context.version.sourceFilename ?? '';
  const delta = numberField('偏移增量（B）', original.deltaBytes, {
    step: 1, disabled: Boolean(page.readOnly),
  });
  const effective = element('output', { className: 'tool-readout', 'data-value': 'effective-offset' });
  let previewId;
  let preparedDelta;
  let requestNumber = 0;
  let disposed = false;
  const commit = draftCommit(options, page, true);
  const refresh = button('刷新对齐预览', prepare, {
    className: 'tool-control-action', disabled: Boolean(page.readOnly),
  });
  const adjust = amount => {
    if (!Number.isSafeInteger(delta.valueAsNumber)) return;
    delta.value = String(delta.valueAsNumber + amount);
    changed();
  };
  const lower = button('−1', () => adjust(-1), { 'aria-label': '偏移增量减 1', disabled: Boolean(page.readOnly) });
  const raise = button('+1', () => adjust(1), { 'aria-label': '偏移增量加 1', disabled: Boolean(page.readOnly) });
  function render() {
    const value = delta.valueAsNumber;
    try {
      const { effectiveOffsetBytes } = withRasterDelta(original, context.version.asset.byteLength, value);
      const signed = value < 0 ? '− ' + Math.abs(value) : '+ ' + value;
      effective.value = original.baseOffsetBytes + ' ' + signed + ' = ' + effectiveOffsetBytes + ' B';
      refresh.disabled = Boolean(page.readOnly);
      lower.disabled = Boolean(page.readOnly);
      raise.disabled = Boolean(page.readOnly);
    } catch {
      effective.value = '偏移须为文件范围内的整数。';
      refresh.disabled = true;
      lower.disabled = Boolean(page.readOnly) || !Number.isSafeInteger(value);
      raise.disabled = lower.disabled;
    }
    page.setAvailable(Boolean(previewId && value === preparedDelta));
  }

  function changed() {
    ++requestNumber;
    discardPreview(workbench, context, previewId);
    previewId = undefined;
    preparedDelta = undefined;
    preview.setLayers({ parse: original, grid: context.grid });
    page.report('增量已调整，请刷新叠图预览。');
    render();
  }

  async function prepare() {
    if (refresh.disabled) return { ok: false, message: '请输入有效的字节增量。' };
    const value = delta.valueAsNumber;
    const sequence = ++requestNumber;
    const reply = await workbench.request('tools.prepareAlignment', { ...draftBase(context), deltaBytes: value });
    if (disposed || sequence !== requestNumber || !isCurrent(workbench, context)) {
      discardPreview(workbench, context, reply.value?.previewId);
      return { ok: false, message: '该对齐预览已被替换。' };
    }
    if (!reply.ok) {
      page.report(reply.message, 'error');
      return reply;
    }
    discardPreview(workbench, context, previewId);
    ({ previewId } = reply.value);
    preparedDelta = value;
    preview.setLayers({ parse: reply.value.parse, grid: reply.value.grid });
    page.report('正在预览从 ' + reply.value.parse.effectiveOffsetBytes + ' B 读取的栅格。');
    render();
    return reply;
  }

  async function save() {
    if (page.readOnly) return { ok: false, message: '当前版本只读。' };
    if (!previewId || preparedDelta !== delta.valueAsNumber) {
      const reply = await prepare();
      const message = reply.ok ? '请核对对齐预览，再应用栅格偏移。' : reply.message;
      if (message) page.report(message, reply.ok ? 'neutral' : 'error');
      return { ok: false, message };
    }
    const reply = await commit('tools.applyAlignment', { previewId });
    if (reply.ok) {
      const current = workbench.context();
      context.parse = current.parse;
      context.grid = current.grid;
      previewId = undefined;
      preparedDelta = undefined;
      preview.setLayers({ parse: current.parse, grid: current.grid });
      render();
      page.report('栅格偏移已保存。');
    }
    return reply;
  }

  delta.addEventListener('input', changed);
  page.controls.append(
    element('div', { className: 'field' }, element('span', {}, '原始栅格起点'),
      element('output', { className: 'tool-readout' }, original.baseOffsetBytes + ' B · ' + name)),
    element('div', { className: 'field' }, element('span', {}, '偏移增量（B）'),
      element('div', { className: 'tool-stepper' }, lower, delta, raise)),
    element('div', { className: 'field' }, element('span', {}, '有效读取起点'), effective),
    refresh);
  page.preview.append(element('p', { className: 'tool-preview-note tool-warning' }, '改变读取起点后，书架和控制点需要重新核对。'));
  render();
  applyAndClose(page, save, workbench, close, '已保存栅格偏移。');
  return {
    dirty: () => delta.valueAsNumber !== context.parse.deltaBytes,
    save,
    dispose() {
      disposed = true;
      discardPreview(workbench, context, previewId);
      preview.dispose();
      page.dispose();
    },
  };
}
