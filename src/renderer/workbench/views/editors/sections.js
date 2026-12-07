import {
  describeShelfSections, planPadSection, planRemoveSection, positiveInteger,
} from '../../../../shared/annotations/index.js';
import { mapMetrics } from '../../../../shared/map/index.js';
import { button, element, field, input } from '../../core/dom.js';
import { invalidEdit } from './geometry.js';

const diagramLimit = 18;
const asymmetricMessage = '请先使用「设置列数」或「编辑编号、区域与 A/B 面」统一两面列数。';

function sectionSlot(column, selectColumn, selected) {
  return selectColumn ? button(column + '列', () => selectColumn(column), {
    className: 'section-slot', 'data-section-column': column, 'aria-pressed': String(column === selected),
  }) : element('span', { className: 'section-slot' }, column + '列');
}

function padSlot(info, side, selectSide, active) {
  const before = side === 'before';
  const column = before ? Math.max(1, info.startColumn - 1) : info.endColumn + 1;
  const title = (before ? '前补' : '后补') + `一节（${column}列）`;
  return button(title, () => selectSide(side), {
    className: 'section-slot extension', 'data-section-side': side, 'aria-pressed': String(side === active),
  });
}

function visibleSectionSlots(info, options) {
  const { selected, side, selectColumn } = options;
  const count = info.columns;
  const index = positiveInteger(selected) && selected <= info.endColumn ? Math.max(0, selected - info.startColumn) : 0;
  const start = side === 'after' ? Math.max(0, count - diagramLimit) : Math.floor(index / diagramLimit) * diagramLimit;
  const length = Math.min(count - start, diagramLimit);
  const ellipsis = () => element('span', { className: 'muted', 'aria-hidden': true }, '…');
  return [
    start ? ellipsis() : null,
    ...Array.from({ length }, (_, i) => sectionSlot(info.sectionAt(start + i).column, selectColumn, selected)),
    start + length < count ? ellipsis() : null,
  ];
}

export function renderSectionDiagram(info, options) {
  if (info.asymmetricColumns) return element('p', { className: 'form-warning' },
    `A 面 ${info.aColumns} 列 · B 面 ${info.bColumns} 列。${asymmetricMessage}`);
  const { side, selectSide } = options;
  const tiles = visibleSectionSlots(info, options);
  const sectionLength = Math.round(1000 * info.lengthM / info.columns);
  return element('div', { className: 'section-diagram', 'aria-label': '书架分节示意图' },
    element('small', { className: 'section-face' }, 'A 面 · S → E'),
    element('div', { className: 'section-tiles' },
      selectSide ? padSlot(info, 'before', selectSide, side) : null, tiles,
      selectSide ? padSlot(info, 'after', selectSide, side) : null),
    element('small', { className: 'section-face' }, `B 面 · 单节约 ${sectionLength} mm`));
}

function sectionContext(app, shelf) {
  const { parse, snapshot, shelfLabels } = app.context();
  const map = mapMetrics(parse);
  const label = shelfLabels?.byShelf?.get(shelf.id);
  return { map, label, info: describeShelfSections(shelf, label, map),
    peers: snapshot.shelves.filter(peer => peer.id !== shelf.id && peer.lifecycle === 'active' && peer.regionId === shelf.regionId)
      .map(peer => ({ shelf: peer, label: shelfLabels?.byShelf?.get(peer.id) })) };
}

function sectionRange({ a, startColumn }) {
  return a === 1 ? startColumn + '列' : `${startColumn}–${startColumn + (a - 1)}列`;
}

function plannedOutline(points) {
  return { points, stroke: '#75e4c2', fill: '#75e4c216', dash: [5, 3] };
}

function sectionEditor(app, shelf, info, settings) {
  const { kind, title, label, submitLabel, extra, getPlan, getOptions, describe, draw, command } = settings;
  const enabled = input(label, { type: 'checkbox', checked: true, disabled: info.asymmetricColumns });
  const diagram = element('div');
  const note = element('p', { role: 'status', 'data-section-summary': true });
  const body = element('div', { className: 'form-stack' }, diagram, extra,
    element('label', { className: 'form-row' }, enabled, label), note);
  let current;
  function update(focus) {
    current = getPlan(enabled.checked);
    diagram.replaceChildren(renderSectionDiagram(info, getOptions(update)));
    if (focus) diagram.querySelector(focus)?.focus({ preventScroll: true });
    note.textContent = info.asymmetricColumns ? '' : current.error ?? describe(current);
    note.className = current.error ? 'form-warning' : 'muted';
    note.hidden = info.asymmetricColumns;
    body.dispatchEvent(new Event('editor-validity', { bubbles: true }));
    app.repaint();
  }
  enabled.addEventListener('change', () => update());
  extra?.querySelector('input')?.addEventListener('input', () => update());
  update();
  return {
    kind, title: shelf.displayCode + ' · ' + title, submitLabel, body, frameCorners: shelf.cornersGrid,
    canConfirm: () => !current.error,
    confirm: () => current.error ? invalidEdit(current.error) : command(enabled.checked),
    overlays: () => current.error ? [] : draw(current),
  };
}

export function removeSectionEditor(app, shelf) {
  const { map, label, info } = sectionContext(app, shelf);
  let selected = info.endColumn;
  const custom = !info.asymmetricColumns && info.columns > diagramLimit ? input('移除节序号', {
    type: 'number', min: info.startColumn, max: info.endColumn, step: 1, value: selected,
  }) : null;
  const selection = () => custom ? custom.valueAsNumber : selected;
  return sectionEditor(app, shelf, info, {
    kind: 'removeSection', title: '移除节', label: '是否保留节序号', submitLabel: '移除选中节',
    extra: custom ? field('移除节序号', custom) : null,
    getPlan: keepNumbers => planRemoveSection({ shelf, label, map, targetColumn: selection(), keepNumbers }),
    getOptions: update => ({ selected: selection(), selectColumn(column) {
      selected = column;
      if (custom) custom.value = column;
      update(`[data-section-column="${column}"]`);
    } }),
    describe({ primary, secondary }) {
      const first = sectionRange(primary.faceConfig);
      return secondary ? `拆分为前后两段：${first} 与 ${sectionRange(secondary.faceConfig)}，两段共用架号。`
        : `缩短书架，保留 ${first}。`;
    },
    draw({ primary, secondary }) {
      const points = info.sectionAt(selection() - info.startColumn).cornersGrid;
      return [{ points, stroke: '#f4bf74', fill: '#f4bf742e' },
        plannedOutline(primary.cornersGrid), ...(secondary ? [plannedOutline(secondary.cornersGrid)] : [])];
    },
    command: keepNumbers => ({ kind: 'shelf.removeSection', shelfId: shelf.id, targetColumn: selection(), keepNumbers }),
  });
}

export function padSectionEditor(app, shelf) {
  const { map, label, info, peers } = sectionContext(app, shelf);
  let side = info.startColumn > 1 ? 'before' : 'after';
  return sectionEditor(app, shelf, info, {
    kind: 'padSection', title: '节补齐', label: '是否合并书架', submitLabel: '补齐一节',
    getPlan: mergeAdjacent => planPadSection({ shelf, label, map, peers, side, mergeAdjacent }),
    getOptions: update => ({ side, selectSide(value) {
      side = value;
      update(`[data-section-side="${side}"]`);
    } }),
    describe({ faceConfig, mergedPeerId }) {
      const other = peers.find(({ shelf: peer }) => peer.id === mergedPeerId)?.shelf;
      return other ? `将与相邻书架 ${other.displayCode} 合并为一架，列号为 ${sectionRange(faceConfig)}。`
        : `补齐后列号为 ${sectionRange(faceConfig)}。`;
    },
    draw({ cornersGrid }) {
      return [{ points: shelf.cornersGrid, stroke: '#f4bf74', dash: [5, 3] }, plannedOutline(cornersGrid)];
    },
    command: mergeAdjacent => ({ kind: 'shelf.padSection', shelfId: shelf.id, side, mergeAdjacent }),
  });
}
