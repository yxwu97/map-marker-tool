export const COMMAND_REASONS = Object.freeze({
  noProject: '请先打开或新建项目。',
  noMap: '请先导入或选择地图。',
  readOnly: '当前为只读发布版，从此版创建草稿后可编辑。',
  readOnlyFile: '当前项目文件以只读方式打开。',
  frozen: '当前版本已结束，请切换到草稿后编辑。',
  preview: '请先完成并保存当前编辑，或取消本次编辑。',
  submitting: '正在保存草稿，请等待结果。',
  saveFailed: '草稿保存失败，请先重试保存或取消本次编辑。',
  conflict: '草稿修订已更新，请按最新修订重新预览。',
  oneShelf: '请选择一架当前有效书架。',
  shelves: '请至少选择一架当前有效书架。',
  multipleShelves: '请至少选择两架当前有效书架。',
  twoShelves: '请选择恰好两架当前有效书架。',
  region: '请选择当前地图中的一个区域。',
  point: '请在地图上指定一个有效的栅格位置。',
  businessCode: '当前书架没有业务编号。',
  noUndo: '当前草稿没有可撤销的操作。',
  noRedo: '当前草稿没有可重做的操作。',
  stale: '当前项目、地图或版本已切换，请重新执行命令。',
  missingHandler: '当前界面无法执行此操作。',
});

const definitions = Object.freeze({
  'project.create': { label: '新建本地项目…' },
  'project.open': { label: '打开项目文件…' },
  'project.backup': { label: '备份项目…', scope: 'project' },
  'map.import': { label: '导入或更换底图…', scope: 'project' },
  'map.history': { label: '查看历史版本', scope: 'map' },
  'map.fit': { label: '适配整图', scope: 'map' },
  'map.selectionTool': { label: '选择', scope: 'map', idle: true },
  'map.panTool': { label: '平移', scope: 'map', idle: true },
  'map.copyWorldPoint': { label: '复制世界坐标', scope: 'map', target: 'point' },
  'tool.display': { label: '显示与解析设置…', scope: 'map', keywords: '打开显示设置 镜像 翻转 旋转' },
  'tool.raster': { label: '栅格对齐', scope: 'map' },
  'tool.calibration': { label: '导出坐标校准', scope: 'map' },
  'tool.recognition': { label: '识别与校验', scope: 'map' },
  'draft.save': { label: '保存草稿', scope: 'map', write: true, shortcut: '⌘S / Ctrl+S' },
  'draft.undo': { label: '撤销', scope: 'map', write: true, idle: true, shortcut: '⌘Z / Ctrl+Z' },
  'draft.redo': { label: '重做', scope: 'map', write: true, idle: true, shortcut: '⌘⇧Z / Ctrl+Y' },
  'draft.history': { label: '查看操作记录', scope: 'map' },
  'draft.publish': { label: '发布版本', scope: 'map', write: true },
  'export.menu': { label: '导出', scope: 'map' },
  'export.csv': { label: '节点 CSV', scope: 'map' },
  'export.mapPng': { label: '整图 PNG', scope: 'map' },
  'region.json': { label: '区域 JSON', scope: 'map', target: 'region' },
  'region.png': { label: '区域裁图 PNG', scope: 'map', target: 'region' },
  'region.new': { label: '绘制区域', scope: 'map', write: true, idle: true },
  'region.newAt': { label: '在此处开始绘制区域', scope: 'map', target: 'point', write: true, idle: true },
  'region.boundary': { label: '编辑区域边界', scope: 'map', target: 'region', write: true, idle: true },
  'region.layout': { label: '预览排布', scope: 'map', target: 'region', write: true, idle: true },
  'shelf.new': { label: '手工补建', scope: 'map', write: true, idle: true },
  'shelf.newAt': { label: '在此处手工补建', scope: 'map', target: 'point', write: true, idle: true },
  'shelf.fit': { label: '框选识别', scope: 'map', write: true, idle: true },
  'shelf.fitAt': { label: '从此处框选识别', scope: 'map', target: 'point', write: true, idle: true },
  'shelf.locate': { label: '在地图上定位', scope: 'map', target: 'oneShelf', idle: true, keywords: '让书架居中 双击' },
  'shelf.editBusiness': { label: '编辑编号、区域与 A/B 面…', scope: 'map', target: 'oneShelf', write: true, idle: true, keywords: '业务属性 编辑业务编号 单架' },
  'shelf.editCorners': { label: '编辑四角', scope: 'map', target: 'oneShelf', write: true, idle: true, shortcut: 'F2' },
  'shelf.reviewNext': { label: '确认复核并下一件', scope: 'map', target: 'oneShelf', write: true, idle: true, shortcut: 'Enter' },
  'shelf.copyBusiness': { label: '复制业务编号', scope: 'map', target: 'oneShelf' },
  'shelf.delete': { label: '移至已删除…', scope: 'map', target: 'shelves', write: true, idle: true },
  'shelf.batch': { label: '批量处理…', scope: 'map', target: 'multipleShelves', write: true, idle: true },
  'shelf.batchReview': { label: '确认复核', scope: 'map', target: 'multipleShelves', write: true, idle: true },
  'shelf.batchRegion': { label: '批量设置区域…', scope: 'map', target: 'multipleShelves', write: true, idle: true },
  'shelf.batchFace': { label: '批量设置 A/B 面…', scope: 'map', target: 'multipleShelves', write: true, idle: true },
  'shelf.layout': { label: '成组排布…', scope: 'map', target: 'multipleShelves', write: true, idle: true },
  'shelf.merge': { label: '合并两架…', scope: 'map', target: 'twoShelves', write: true, idle: true },
  'selection.clear': { label: '清空选择', scope: 'map', target: 'shelves', idle: true, shortcut: 'Esc' },
  'command.open': { label: '搜索并运行命令…', shortcut: '⌘K / Ctrl+K' },
});

const sections = Object.freeze({
  toolbar: ['export.menu', 'draft.save', 'draft.publish', 'command.open'],
  row: ['shelf.locate', 'shelf.reviewNext', 'shelf.editBusiness', 'shelf.editCorners', 'shelf.copyBusiness', 'shelf.delete'],
  shelf: ['shelf.editCorners', 'shelf.reviewNext', 'shelf.locate', 'shelf.copyBusiness', 'draft.history', 'shelf.delete'],
  multi: ['shelf.batchReview', 'shelf.batchRegion', 'shelf.batchFace', 'shelf.batch', 'shelf.layout', 'shelf.merge', 'selection.clear', 'shelf.delete'],
  region: ['region.boundary', 'region.layout', 'region.png'],
  blank: ['shelf.fitAt', 'shelf.newAt', 'region.newAt', 'map.copyWorldPoint', 'map.fit', 'tool.display'],
  export: ['export.csv', 'region.json', 'region.png', 'export.mapPng'],
});

const shelfResults = ['shelf.locate', 'shelf.editBusiness', 'shelf.editCorners', 'shelf.reviewNext'];
const paletteIds = Object.keys(definitions).filter(id => !['export.menu', 'command.open'].includes(id) &&
  definitions[id].target !== 'point');

function indexContext(context) {
  const shelves = new Map((context.snapshot?.shelves ?? [])
    .filter(shelf => shelf.lifecycle === 'active').map(shelf => [shelf.id, shelf]));
  const regions = new Map((context.snapshot?.regions ?? []).map(region => [region.id, region]));
  return { shelves, regions };
}

export function commandScope(context) {
  return { sessionId: context.sessionId, mapId: context.mapId, versionId: context.versionId };
}

export function sameCommandScope(a, b) {
  return a.sessionId === b.sessionId && a.mapId === b.mapId && a.versionId === b.versionId;
}

function availableScope(definition, context) {
  if (definition.scope && !context.sessionId) return COMMAND_REASONS.noProject;
  if (definition.scope === 'map' && (!context.mapId || !context.versionId)) return COMMAND_REASONS.noMap;
  if (definition.write && context.status === 'published') return COMMAND_REASONS.readOnly;
  if (definition.write && context.status === 'discarded') return COMMAND_REASONS.frozen;
  if (definition.write && context.readOnly) return COMMAND_REASONS.readOnlyFile;
  return '';
}

function editingReason(id, definition, context) {
  if (id === 'draft.save') {
    return context.saveState === 'conflict' ? COMMAND_REASONS.conflict : '';
  }
  if (definition.write && context.saveState === 'submitting') return COMMAND_REASONS.submitting;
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
  const label = id === 'shelf.batchReview' && target.shelfIds.length
    ? `确认复核 ${target.shelfIds.length} 架` : definition.label;
  return { id, label, enabled: !reason, reason, target, scope: commandScope(context), shortcut: definition.shortcut };
}

export function commandState(id, context, target = {}) {
  return commandStateAt(id, context, target, indexContext(context));
}

export function menuCommands(context, { surface, shelfId, regionId, gridPoint }) {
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
  }
  if (!Object.hasOwn(sections, section)) return [];
  return sections[section].map(id => {
    const entry = commandStateAt(id, context, target, index);
    if (section === 'shelf' && id === 'shelf.locate') return { ...entry, label: '让书架居中' };
    if (section === 'row' && id === 'shelf.locate') return { ...entry, shortcut: '双击' };
    return entry;
  });
}

const normalize = value => (value ?? '').normalize('NFKC').trim().toLocaleLowerCase();

function shelfScore(shelf, query) {
  const codes = [normalize(shelf.displayCode), normalize(shelf.businessCode)];
  if (codes.includes(query)) return 0;
  if (codes.some(code => code.startsWith(query))) return 1;
  if (codes.some(code => code.includes(query))) return 2;
  return Infinity;
}

export function searchCommands(query, context, { shelfLimit = 20 } = {}) {
  const index = indexContext(context);
  const term = normalize(query);
  const all = paletteIds.map(id => commandStateAt(id, context, {}, index));
  if (!term) return all;
  const actions = all.filter(({ id, label }) => normalize(`${id} ${label} ${definitions[id].keywords ?? ''}`).includes(term));
  const matches = [...index.shelves.values()].map(shelf => ({ shelf, score: shelfScore(shelf, term) }))
    .filter(({ score }) => Number.isFinite(score)).sort((a, b) => a.score - b.score);
  const objectActions = matches.slice(0, shelfLimit).flatMap(({ shelf }) => shelfResults.map(id => {
    const entry = commandStateAt(id, context, { shelfId: shelf.id }, index);
    const title = shelf.businessCode ? `${shelf.displayCode} · ${shelf.businessCode}` : shelf.displayCode;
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
      if (source.scope && !sameCommandScope(source.scope, context)) reason = COMMAND_REASONS.stale;
      if (!reason && typeof handler !== 'function') reason = COMMAND_REASONS.missingHandler;
      if (reason) {
        onDisabled(reason, entry ?? source);
        return { ok: false, reason };
      }
      return handler(entry.target, context, entry);
    },
  };
}
