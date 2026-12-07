import { formatExportCoord, UNASSIGNED_GROUP } from '../../../shared/exports/index.js';
import { gridToWorld, worldToGrid } from '../../../shared/map/index.js';

const pending = '点名待确认';
const unassigned = `未归区 · ${pending}`;
const faceSlots = [['A', 'S'], ['A', 'E'], ['B', 'S'], ['B', 'E']];
const formalSlot = /^\d+架[AB]面\d+列[SE]$/;
const faceModeLabels = { double: '双面书架（A/B面）', singleA: '单面书架（仅A面）', singleB: '单面书架（仅B面）' };

export function shelfFaceModeLabel(mode) {
  return faceModeLabels[mode] ?? faceModeLabels.double;
}

export function shelfBusinessFaceLines(business) {
  if (!business) return [];
  const { aCode, bCode, aRange, bRange } = business;
  return [[aCode, aRange, 'A'], [bCode, bRange, 'B']].filter(([code]) => code)
    .map(([code, range, face]) => {
      const columns = range ? ' · 列 ' + [...new Set(range)].join('–') : '';
      return face + ' 面 ' + code + columns;
    });
}

function pendingName(rack, face, end) {
  return `${rack}${face ? face + '面' : ''}${end ?? ''} · ${pending}`;
}

export function shelfCornerName(label, index) {
  const corner = label?.corners?.[index];
  if (corner?.formal) return corner.displayName;
  return label?.regionId ? pendingName(label.rackCode, corner?.face, corner?.end) : unassigned;
}

export function geometryCornerName(axis, index) {
  const slot = (index - axis + 4) % 4;
  return `长边${slot < 2 ? '一' : '二'} · ${slot % 2 ? '末端' : '起端'}`;
}

export function formatNumberingChange(value) {
  if (!value) return '—';
  const { group, displayNames } = value;
  const names = displayNames.map((name, index) => {
    if (group === UNASSIGNED_GROUP && formalSlot.test(name)) return name;
    if (!name.startsWith(group)) return null;
    const suffix = name.slice(group.length);
    if (formalSlot.test(suffix)) return name;
    const backup = /^(\d+架)-P[1-4]$/.exec(suffix);
    return backup ? pendingName(group + backup[1], ...faceSlots[index]) : null;
  });
  const description = group === UNASSIGNED_GROUP && !names.some(Boolean) ? unassigned
    : `${group} · ${names.map(name => name ?? pending).join('、')}`;
  return [description, Object.hasOwn(value, 'businessCode') ? '业务编号 ' + (value.businessCode ?? '—') : '',
    value.faceMode && shelfFaceModeLabel(value.faceMode)].filter(Boolean).join(' · ');
}

const finitePair = pair => Array.isArray(pair) && pair.length === 2 &&
  Number.isFinite(pair[0]) && Number.isFinite(pair[1]);

function coordinateParameters(parse, offsetM) {
  return finitePair(parse?.originM) && finitePair(parse?.resolutionM) &&
    parse.resolutionM.every(value => value !== 0) &&
    Number.isFinite(offsetM?.x) && Number.isFinite(offsetM?.y);
}

function calibratedCorner(point, parse, offsetM, format) {
  if (!finitePair(point) || !coordinateParameters(parse, offsetM)) return null;
  const [x, y] = gridToWorld(point, parse);
  return [format(x, offsetM.x), format(y, offsetM.y)];
}

export function formatCornerCoordinates(point, parse, offsetM) {
  const pair = calibratedCorner(point, parse, offsetM, formatExportCoord);
  return pair?.every(value => value !== null) ? pair : null;
}

export function calibratedCornerCoordinates(point, parse, offsetM) {
  const pair = calibratedCorner(point, parse, offsetM, (coord, offset) => coord + offset);
  return finitePair(pair) ? pair : null;
}

export function cornerGridAxis(value, axis, parse, offsetM) {
  if (!Number.isFinite(value) || ![0, 1].includes(axis) || !coordinateParameters(parse, offsetM)) return NaN;
  const world = parse.originM.slice();
  world[axis] = value - (axis === 0 ? offsetM.x : offsetM.y);
  const coordinate = worldToGrid(world, parse)[axis];
  return Number.isFinite(coordinate) ? coordinate : NaN;
}
