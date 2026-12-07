import { isStructuredShelfBusiness, matchesShelfBusinessQuery } from '../../shared/annotations/business-code.js';
import { formatShortcutForPlatform } from '../../shared/platform-ui.js';

export const COMMAND_REASONS = Object.freeze({
  noProject: '请先打开或新建项目。',
  noMap: '请先导入或选择地图。',
  readOnly: '当前项目只读。',
  readOnlyFile: '当前项目文件以只读方式打开。',
  frozen: '请切换至当前地图后编辑。',
  preview: '请先完成并保存当前编辑，或取消本次编辑。',
  submitting: '请等待保存完成。',
  savingProjectAs: '正在另存项目，请稍候。',
  saveFailed: '保存失败，请先重试保存或取消本次编辑。',
  conflict: '地图数据已更新，请重新预览。',
  oneShelf: '请选择一架当前有效书架。',
  shelves: '请至少选择一架当前有效书架。',
  multipleShelves: '请至少选择两架当前有效书架。',
  twoShelves: '请选择恰好两架当前有效书架。',
  region: '请选择当前地图中的一个区域。',
  firstRegion: '当前区域已在首位。',
  lastRegion: '当前区域已在末位。',
  point: '请在地图上指定一个有效的栅格位置。',
  businessCode: '当前书架没有业务编号。',
  noUndo: '当前地图没有可撤销的操作。',
  noRedo: '当前地图没有可重做的操作。',
  deletedShelf: '请选择一架已删除的书架。',
  noDeletedShelves: '当前没有已删除的书架。',
  noAuxiliaries: '当前没有辅助图形。',
  mapItem: '请选择当前项目中的地图。',
  stale: '当前项目、地图或版本已切换，请重新执行命令。',
  missingHandler: '当前界面无法执行此操作。',
});

const definitions = Object.freeze({
  'project.create': { label: '新建本地项目…' },
  'project.open': { label: '打开项目文件…' },
  'project.backup': { label: '备份项目…', scope: 'project' },
  'project.saveMenu': { label: '保存选项', scope: 'project' },
  'project.saveAs': { label: '另存为…', scope: 'project', shortcut: '⌘⇧S / Ctrl+Shift+S',
    keywords: '地图另存为 复制项目 保存副本' },
  'map.import': { label: '导入或更换底图…', scope: 'project' },
  'map.delete': { label: '删除地图…', scope: 'project', projectWrite: true, target: 'mapItem', idle: true },
  'map.fit': { label: '适配整图', scope: 'map' },
  'map.selectionTool': { label: '选择', scope: 'map', idle: true },
  'map.panTool': { label: '平移', scope: 'map', idle: true },
  'map.copyWorldPoint': { label: '复制世界坐标', scope: 'map', target: 'point' },
  'analysis.menu': { label: '测量分析', scope: 'map' },
  'analysis.distance': { label: '距离测量', scope: 'map' },
  'analysis.area': { label: '面积测量', scope: 'map' },
  'analysis.angle': { label: '角度测量', scope: 'map' },
  'auxiliary.menu': { label: '添加辅助', scope: 'map', write: true, idle: true },
  'auxiliary.point': { label: '辅助点', scope: 'map', write: true, idle: true },
  'auxiliary.line': { label: '辅助线', scope: 'map', write: true, idle: true },
  'auxiliary.rect': { label: '辅助矩形', scope: 'map', write: true, idle: true },
  'auxiliary.circle': { label: '辅助圆', scope: 'map', write: true, idle: true },
  'auxiliary.clear': { label: '清空全部辅助…', scope: 'map', write: true, idle: true },
  'tool.display': { label: '显示与解析设置…', scope: 'map', keywords: '打开显示设置 镜像 翻转 旋转' },
  'tool.raster': { label: '栅格对齐', scope: 'map' },
  'tool.calibration': { label: '导出坐标校准', scope: 'map' },
  'tool.recognition': { label: '识别与校验', scope: 'map' },
  'draft.save': { label: '保存', scope: 'map', write: true, shortcut: '⌘S / Ctrl+S' },
  'draft.undo': { label: '撤销', scope: 'map', write: true, idle: true, shortcut: '⌘Z / Ctrl+Z' },
  'draft.redo': { label: '重做', scope: 'map', write: true, idle: true, shortcut: '⌘⇧Z / Ctrl+Y' },
  'draft.history': { label: '查看操作记录', scope: 'map' },
  'export.menu': { label: '导出', scope: 'map' },
  'export.csv': { label: '节点 CSV', scope: 'map' },
  'export.mapPng': { label: '整图 PNG', scope: 'map' },
  'region.json': { label: '区域 JSON', scope: 'map', target: 'region' },
  'region.png': { label: '区域裁图 PNG', scope: 'map', target: 'region' },
  'region.new': { label: '绘制区域', scope: 'map', write: true, idle: true },
  'region.newAt': { label: '在此处开始绘制区域', scope: 'map', target: 'point', write: true, idle: true },
  'region.fromSelection': { label: '由所选书架建区', scope: 'map', target: 'shelves', write: true, idle: true },
  'region.regroup': { label: '整图重新划区', scope: 'map', write: true, idle: true },
  'region.settings': { label: '区域设置…', scope: 'map', target: 'region', write: true, idle: true },
  'region.businessCode': { label: '业务编号…', scope: 'map', target: 'region', write: true, idle: true,
    keywords: '馆楼区 区域业务编号 自动更新书架业务编号' },
  'region.boundary': { label: '编辑区域边界', scope: 'map', target: 'region', write: true, idle: true },
  'region.layout': { label: '预览排布', scope: 'map', target: 'region', write: true, idle: true },
  'region.orderMenu': { label: '调整顺序…', scope: 'map', target: 'region', write: true, idle: true },
  'region.moveUp': { label: '上移', scope: 'map', target: 'region', write: true, idle: true },
  'region.moveDown': { label: '下移', scope: 'map', target: 'region', write: true, idle: true },
  'region.remove': { label: '删除区域…', scope: 'map', target: 'region', write: true, idle: true },
  'shelf.new': { label: '手工补建', scope: 'map', write: true, idle: true },
  'shelf.newAt': { label: '在此处手工补建', scope: 'map', target: 'point', write: true, idle: true },
  'shelf.fit': { label: '框选识别', scope: 'map', write: true, idle: true },
  'shelf.fitAt': { label: '从此处框选识别', scope: 'map', target: 'point', write: true, idle: true },
  'shelf.locate': { label: '在地图上定位', scope: 'map', target: 'oneShelf', idle: true, keywords: '让书架居中 双击' },
  'shelf.editBusiness': { label: '编辑编号、区域与 A/B 面…', scope: 'map', target: 'oneShelf', write: true, idle: true, keywords: '业务属性 编辑业务编号 单架' },
  'shelf.editCorners': { label: '编辑四角', scope: 'map', target: 'oneShelf', write: true, idle: true, shortcut: 'F2' },
  'shelf.calibrate': { label: '书架坐标校准…', scope: 'map', target: 'shelves', write: true, idle: true,
    keywords: '书架坐标标准 智能校准 矩形 对齐 间距' },
  'shelf.removeSection': { label: '移除节…', scope: 'map', target: 'oneShelf', write: true, idle: true },
  'shelf.padSection': { label: '节补齐…', scope: 'map', target: 'oneShelf', write: true, idle: true },
  'shelf.translate': { label: '书架平移…', scope: 'map', target: 'shelves', write: true, idle: true },
  'shelf.rotate': { label: '书架旋转…', scope: 'map', target: 'shelves', write: true, idle: true },
  'shelf.duplicate': { label: '复制书架', scope: 'map', target: 'oneShelf', write: true, idle: true },
  'shelf.batchColumns': { label: '设置列数…', pluralLabel: '批量设置列数…', scope: 'map', target: 'shelves', write: true, idle: true },
  'shelf.reviewNext': { label: '确认复核并下一件', scope: 'map', target: 'oneShelf', write: true, idle: true, shortcut: 'Enter' },
  'shelf.copyBusiness': { label: '复制业务编号', scope: 'map', target: 'oneShelf' },
  'shelf.restoreDeleted': { label: '恢复书架…', scope: 'map', write: true, idle: true, target: 'deletedShelf' },
  'shelf.purge': { label: '彻底删除…', scope: 'map', write: true, idle: true, target: 'deletedShelf' },
  'shelf.clearDeleted': { label: '清空已删除…', scope: 'map', write: true, idle: true },
  'shelf.delete': { label: '移至已删除…', scope: 'map', target: 'shelves', write: true, idle: true },
  'shelf.batch': { label: '批量处理…', scope: 'map', target: 'multipleShelves', write: true, idle: true },
  'shelf.batchReview': { label: '确认复核', scope: 'map', target: 'multipleShelves', write: true, idle: true },
  'shelf.batchRegion': { label: '批量设置区域…', scope: 'map', target: 'multipleShelves', write: true, idle: true },
  'shelf.batchFace': { label: '批量设置 A/B 面…', scope: 'map', target: 'multipleShelves', write: true, idle: true },
  'shelf.batchFaceMode': { label: '设置单/双面…', pluralLabel: '批量设置单/双面…',
    scope: 'map', target: 'shelves', write: true, idle: true },
  'shelf.layout': { label: '成组排布…', scope: 'map', target: 'multipleShelves', write: true, idle: true },
  'shelf.merge': { label: '合并两架…', scope: 'map', target: 'twoShelves', write: true, idle: true },
  'selection.clear': { label: '清空选择', scope: 'map', target: 'shelves', idle: true, shortcut: 'Esc' },
  'command.open': { label: '搜索并运行命令…', shortcut: '⌘K / Ctrl+K' },
});

const shelfGeometryCommands = ['shelf.batchColumns', 'shelf.calibrate', 'shelf.translate', 'shelf.rotate'];
const singleShelfCommands = ['shelf.removeSection', 'shelf.padSection', ...shelfGeometryCommands, 'shelf.duplicate'];

const sections = Object.freeze({
  toolbar: ['export.menu', 'draft.save', 'command.open'],
  save: ['draft.save', 'project.saveAs'],
  row: ['shelf.locate', 'shelf.reviewNext', 'shelf.editBusiness', 'shelf.editCorners', ...singleShelfCommands,
    'shelf.batchFaceMode', 'shelf.copyBusiness', 'shelf.delete'],
  shelf: ['shelf.editCorners', 'shelf.reviewNext', 'shelf.locate', ...singleShelfCommands,
    'shelf.batchFaceMode', 'shelf.copyBusiness', 'draft.history', 'shelf.delete'],
  multi: ['region.fromSelection', 'shelf.batchReview', 'shelf.batchRegion', 'shelf.batchFace', 'shelf.batchFaceMode',
    ...shelfGeometryCommands,
    'shelf.batch', 'shelf.layout', 'shelf.merge', 'selection.clear', 'shelf.delete'],
  region: ['tool.recognition', 'region.businessCode', 'region.boundary', 'region.layout', 'region.png'],
  regionOrder: ['region.moveUp', 'region.moveDown'],
  blank: ['shelf.fitAt', 'shelf.newAt', 'region.newAt', 'map.copyWorldPoint', 'map.fit', 'tool.display'],
  mapItem: ['map.delete'],
  deletedRow: ['shelf.restoreDeleted', 'shelf.purge'],
  analysis: ['analysis.distance', 'analysis.area', 'analysis.angle'],
  auxiliary: ['auxiliary.point', 'auxiliary.line', 'auxiliary.rect', 'auxiliary.circle', 'auxiliary.clear'],
  export: ['export.csv', 'region.json', 'region.png', 'export.mapPng'],
});

const shelfResults = ['shelf.locate', 'shelf.editBusiness', 'shelf.editCorners', 'shelf.reviewNext'];
const canvasModeIds = ['map.selectionTool', 'map.panTool'];
const anchorIds = ['project.saveMenu', 'export.menu', 'region.orderMenu', 'command.open', 'analysis.menu', 'auxiliary.menu'];
const paletteIds = Object.keys(definitions).filter(id => !anchorIds.includes(id) &&
  !['point', 'mapItem', 'deletedShelf'].includes(definitions[id].target));

function indexContext(context) {
  const shelves = new Map((context.snapshot?.shelves ?? [])
    .filter(shelf => shelf.lifecycle === 'active').map(shelf => [shelf.id, shelf]));
  const deletedShelves = new Set((context.snapshot?.shelves ?? [])
    .filter(shelf => shelf.lifecycle === 'deleted').map(shelf => shelf.id));
  const regions = new Map((context.snapshot?.regions ?? []).map(region => [region.id, region]));
  const maps = new Map((context.maps ?? []).map(map => [map.mapId, map]));
  return { shelves, deletedShelves, regions, maps };
}

export function commandScope(context) {
  return { sessionId: context.sessionId, mapId: context.mapId, versionId: context.versionId };
}

export function sameCommandScope(a, b, scope) {
  return a.sessionId === b.sessionId && (scope === 'project' || a.mapId === b.mapId && a.versionId === b.versionId);
}

function availableScope(definition, context) {
  if (definition.scope && !context.sessionId) return COMMAND_REASONS.noProject;
  if (definition.scope === 'map' && (!context.mapId || !context.versionId)) return COMMAND_REASONS.noMap;
  if (definition.write && context.status === 'published') return COMMAND_REASONS.readOnly;
  if (definition.write && context.status === 'discarded') return COMMAND_REASONS.frozen;
  if ((definition.write || definition.projectWrite) && context.readOnly) return COMMAND_REASONS.readOnlyFile;
  return '';
}

function editingReason(id, definition, context) {
  if (context.savingProjectAs && (definition.write || definition.projectWrite ||
      ['project.saveMenu', 'project.saveAs'].includes(id))) return COMMAND_REASONS.savingProjectAs;
  if (id === 'draft.save') {
    return context.saveState === 'conflict' ? COMMAND_REASONS.conflict : '';
  }
  if ((definition.write || definition.projectWrite) && (context.saveState === 'submitting' || context.deletingMap)) return COMMAND_REASONS.submitting;
  if (definition.write && context.saveState === 'saveFailed') return COMMAND_REASONS.saveFailed;
  if (definition.write && context.saveState === 'conflict') return COMMAND_REASONS.conflict;
  if (definition.idle && context.editor) return COMMAND_REASONS.preview;
  return '';
}

function commandTarget(definition, context, supplied, index) {
  const target = { ...supplied };
  const wantsShelves = ['oneShelf', 'shelves', 'multipleShelves', 'twoShelves'].includes(definition.target);
  if (wantsShelves || supplied.shelfId != null || supplied.shelfIds != null) {
    const ids = supplied.shelfIds ?? (supplied.shelfId == null ? context.selectedIds ?? [] : [supplied.shelfId]);
    target.shelfIds = [...new Set(ids)];
    if (target.shelfIds.length === 1) target.shelfId = target.shelfIds[0];
  }
  if (definition.target === 'region') target.regionId ??= context.selectedRegionId;
  if (Array.isArray(target.gridPoint)) target.gridPoint = target.gridPoint.slice();
  let reason = '';
  if (wantsShelves) {
    const size = target.shelfIds.length;
    const available = target.shelfIds.every(id => index.shelves.has(id));
    if (!available || !size) reason = COMMAND_REASONS[definition.target];
    else if (definition.target === 'oneShelf' && size !== 1) reason = COMMAND_REASONS.oneShelf;
    else if (definition.target === 'multipleShelves' && size < 2) reason = COMMAND_REASONS.multipleShelves;
    else if (definition.target === 'twoShelves' && size !== 2) reason = COMMAND_REASONS.twoShelves;
  }
  if (definition.target === 'region' && !index.regions.has(target.regionId)) reason = COMMAND_REASONS.region;
  if (definition.target === 'mapItem' && !index.maps.has(target.mapId)) reason = COMMAND_REASONS.mapItem;
  if (definition.target === 'deletedShelf' && !index.deletedShelves.has(target.shelfId)) reason = COMMAND_REASONS.deletedShelf;
  if (definition.target === 'point' && !(Array.isArray(target.gridPoint) && target.gridPoint.length === 2 &&
      target.gridPoint.every(Number.isFinite))) {
    reason = COMMAND_REASONS.point;
  }
  return { target, reason };
}

function commandStateAt(id, context, supplied, index) {
  const definition = definitions[id];
  if (!Object.hasOwn(definitions, id)) return null;
  const { target, reason: targetReason } = commandTarget(definition, context, supplied, index);
  let reason = availableScope(definition, context) || editingReason(id, definition, context) || targetReason;
  if (!reason && id === 'shelf.copyBusiness' && !index.shelves.get(target.shelfId)?.businessCode) {
    reason = COMMAND_REASONS.businessCode;
  }
  if (!reason && id === 'draft.undo' && !(context.operationCursor > 0)) reason = COMMAND_REASONS.noUndo;
  if (!reason && id === 'draft.redo' && !(context.operationCursor < context.operationCount)) reason = COMMAND_REASONS.noRedo;
  if (!reason && id === 'shelf.clearDeleted' && !index.deletedShelves.size) reason = COMMAND_REASONS.noDeletedShelves;
  if (!reason && id === 'auxiliary.clear' && !context.snapshot?.auxiliaries?.length) reason = COMMAND_REASONS.noAuxiliaries;
  const regions = context.snapshot?.regions;
  if (!reason && id === 'region.moveUp' && target.regionId === regions?.[0]?.id) reason = COMMAND_REASONS.firstRegion;
  if (!reason && id === 'region.moveDown' && target.regionId === regions?.at(-1)?.id) reason = COMMAND_REASONS.lastRegion;
  let label = definition.label;
  if (id === 'shelf.batchReview' && target.shelfIds.length) label = `确认复核 ${target.shelfIds.length} 架`;
  if (definition.pluralLabel && target.shelfIds.length > 1) label = definition.pluralLabel;
  const shortcut = formatShortcutForPlatform(definition.shortcut, context.platform);
  return { id, label, enabled: !reason, reason, target, scope: commandScope(context), shortcut };
}

export function commandState(id, context, target = {}) {
  return commandStateAt(id, context, target, indexContext(context));
}

export function menuCommands(context, { surface, shelfId, regionId, gridPoint, mapId }) {
  const index = indexContext(context);
  const selected = [...new Set(context.selectedIds ?? [])].filter(id => index.shelves.has(id));
  let section = surface;
  let target = {};
  if (surface === 'canvas' || surface === 'row') {
    if (index.shelves.has(shelfId)) {
      const shelfIds = selected.includes(shelfId) ? selected : [shelfId];
      section = shelfIds.length > 1 ? 'multi' : surface === 'row' ? 'row' : 'shelf';
      target = { shelfId, shelfIds };
    } else if (surface === 'row') {
      return [];
    } else if (index.regions.has(regionId)) {
      section = 'region';
      target = { regionId };
    } else {
      section = 'blank';
      target = { gridPoint };
    }
  } else if (surface === 'region') {
    if (!index.regions.has(regionId)) return [];
    target = { regionId };
  } else if (surface === 'regionOrder') target = { regionId };
  else if (surface === 'mapItem') target = { mapId };
  else if (surface === 'deletedRow') target = { shelfId };
  if (!Object.hasOwn(sections, section)) return [];
  const ids = surface === 'canvas' ? [...canvasModeIds, ...sections[section]] : sections[section];
  return ids.map(id => {
    const entry = commandStateAt(id, context, target, index);
    if ((id === 'map.selectionTool' && context.mode === 'select') ||
        (id === 'map.panTool' && context.mode === 'pan')) return { ...entry, shortcut: '当前' };
    if (section === 'shelf' && id === 'shelf.locate') return { ...entry, label: '让书架居中' };
    if (section === 'row' && id === 'shelf.locate') return { ...entry, shortcut: '双击' };
    return entry;
  });
}

const normalize = value => (value ?? '').normalize('NFKC').trim().toLocaleLowerCase();

function shelfScore(shelf, label, query) {
  const codes = [label?.rackCode, shelf.displayCode, shelf.businessCode].map(normalize);
  if (codes.includes(query)) return 0;
  const structuredMatch = isStructuredShelfBusiness(shelf) && matchesShelfBusinessQuery(shelf, label, query);
  if (structuredMatch && /^(?:\d{9}|\d{12})$/.test(query)) return 0;
  if (codes.some(code => code.startsWith(query))) return 1;
  if (structuredMatch || codes.some(code => code.includes(query))) return 2;
  return Infinity;
}

export function searchCommands(query, context, { shelfLimit = 20 } = {}) {
  const index = indexContext(context);
  const term = normalize(query);
  const all = paletteIds.map(id => commandStateAt(id, context, {}, index));
  if (!term) return all;
  const actions = all.filter(({ id, label }) => normalize(`${id} ${label} ${definitions[id].keywords ?? ''}`).includes(term));
  const matches = [...index.shelves.values()].map(shelf => {
    const label = context.shelfLabels?.byShelf?.get(shelf.id);
    return { shelf, rackCode: label?.rackCode, score: shelfScore(shelf, label, term) };
  }).filter(({ score }) => Number.isFinite(score)).sort((a, b) => a.score - b.score);
  const objectActions = matches.slice(0, shelfLimit).flatMap(({ shelf, rackCode }) => shelfResults.map(id => {
    const entry = commandStateAt(id, context, { shelfId: shelf.id }, index);
    const title = [rackCode, shelf.displayCode, shelf.businessCode].filter(Boolean).join(' · ');
    return { ...entry, label: `${entry.label} · ${title}`, objectLabel: title };
  }));
  return [...objectActions, ...actions];
}

export function reviewNextQueue(context, shelfId) {
  const { shelves } = indexContext(context);
  const visible = context.visibleShelfIds ?? [...shelves.keys()];
  const at = visible.indexOf(shelfId);
  return [...visible.slice(at + 1), ...visible.slice(0, Math.max(0, at))]
    .filter(id => id !== shelfId && shelves.get(id)?.reviewState === 'pending');
}

export function createCommandController({ getContext, handlers, onDisabled = () => {} }) {
  return {
    run(entryOrId, target) {
      const context = getContext();
      const source = typeof entryOrId === 'string' ? { id: entryOrId, target } : entryOrId;
      const entry = commandState(source.id, context, source.target);
      const handler = Object.hasOwn(handlers, source.id) ? handlers[source.id] : null;
      let reason = entry?.reason ?? COMMAND_REASONS.missingHandler;
      if (source.scope && !sameCommandScope(source.scope, context, definitions[source.id]?.scope)) reason = COMMAND_REASONS.stale;
      if (!reason && typeof handler !== 'function') reason = COMMAND_REASONS.missingHandler;
      if (reason) {
        onDisabled(reason, entry ?? source);
        return { ok: false, reason };
      }
      return handler(entry.target, context, entry);
    },
  };
}
