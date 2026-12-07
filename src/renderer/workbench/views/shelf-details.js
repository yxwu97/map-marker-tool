import { shelfGeometry } from '../../../shared/annotations/index.js';
import { element, optionNumber } from '../core/dom.js';
import { formatCornerCoordinates, shelfBusinessFaceLines, shelfCornerName, shelfFaceModeLabel } from './shelf-corners.js';

function cornerDetails(point, index, label, parse, offsetM) {
  const corner = label?.corners?.[index];
  const coords = formatCornerCoordinates(point, parse, offsetM);
  return element('li', { 'data-corner-index': index, 'data-corner-face': corner?.face ?? '' },
    element('strong', { 'data-corner-name': true }, shelfCornerName(label, index)),
    element('div', { className: 'shelf-corner-coordinates' }, coords ? ['X', 'Y'].map((axis, i) =>
      element('span', {}, axis + ' ', element('span', { 'data-corner-coordinate': axis.toLowerCase() }, coords[i])))
      : '坐标不可用'));
}

const metricSize = metres => `${optionNumber(metres * 1000, 0)} mm (${optionNumber(metres)} m)`;

function columnRange(count, start) {
  if (!count) return '待确认';
  const range = count === 1 ? start : `${start}–${start + count - 1}`;
  return `${range} 列（共 ${count} 节）`;
}

function columnDetails(label, faceMode) {
  if (!label?.columnsConfirmed) return ['列数', '列数待确认'];
  const { aColumns, bColumns, startColumn = 1 } = label;
  const a = columnRange(aColumns, startColumn);
  if (faceMode === 'singleA') return ['A 面列数', a];
  if (faceMode === 'singleB') return ['B 面列数', columnRange(bColumns, startColumn)];
  return aColumns === bColumns ? ['列数', a] : ['A / B 面列数', `${a} / ${columnRange(bColumns, startColumn)}`];
}

export function shelfDetails(shelf, { parse, calibration, shelfLabels }) {
  const label = shelfLabels?.byShelf?.get(shelf.id);
  const faceMode = label?.faceMode ?? shelf.faceMode;
  const codes = shelfBusinessFaceLines(label?.business);
  const { length, depth, angle } = shelfGeometry(shelf.cornersGrid, ...parse.resolutionM, shelf.axis);
  const fields = [
    ['长度', metricSize(length)],
    ['进深', metricSize(depth)],
    ['长轴角', optionNumber(angle * 180 / Math.PI, 1) + '°'],
    columnDetails(label, faceMode),
    ['书架面型', shelfFaceModeLabel(faceMode)],
    ['业务编号', codes.length ? codes.map(line => element('div', {}, line)) : shelf.businessCode ?? '—'],
  ];
  return [
    element('strong', { className: 'shelf-details-heading' },
      [label?.rackCode, shelf.displayCode].filter(Boolean).join(' · ')),
    element('p', { className: 'muted' }, '节点 CSV 坐标（m）'),
    element('dl', { className: 'shelf-measurements' }, fields.map(([name, value]) =>
      element('div', {}, element('dt', {}, name), element('dd', {}, value)))),
    element('ol', { className: 'shelf-corners' }, shelf.cornersGrid.map((point, index) =>
      cornerDetails(point, index, label, parse, calibration?.offsetM))),
  ];
}
