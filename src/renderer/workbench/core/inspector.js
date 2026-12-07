import { commandState } from '../../commands/index.js';
import { matchesShelfBusinessQuery } from '../../../shared/annotations/business-code.js';
import { shelfBusinessFaceLines, shelfFaceModeLabel } from '../views/shelf-corners.js';
import { byId, button, element, input, select } from './dom.js';

const CHUNK = 250;
const statuses = [['pending', '待复核'], ['all', '全部书架'], ['reviewed', '已复核'], ['deleted', '已删除'], ['merged', '已合并']];
const statusText = id => statuses.find(([key]) => key === id)?.[1] ?? '待复核';

export function createInspector(app) {
  const root = byId('inspector-content');
  const tabs = byId('inspector-tabs');
  let page = 'shelves';
  let review = 'all';
  let area = '';
  let sort = 'map';
  let query = '';
  let anchor;
  let limit = CHUNK;
  let visible = [];
  let activeList;
  let shelfRoot;
  let regionsControl;
  let deletedCleanup;
  let heading;
  let meter;
  let meterLabel;
  let multiselect = false;
  let regionFormKey;
  let regionScope;
  const expandedRegions = new Set();

  function setPage(name) {
    if (page !== name) {
      page = name;
      if (page === 'regions') regionFormKey = undefined;
    }
    render();
  }

  function selectShelf(shelf, event) {
    const state = app.context();
    const base = state.selectedIds;
    let ids;
    if (event.shiftKey && visible.includes(anchor)) {
      const [first, last] = [visible.indexOf(anchor), visible.indexOf(shelf.id)].sort((a, b) => a - b);
      ids = visible.slice(first, last + 1);
    } else if (event.metaKey || event.ctrlKey || multiselect) {
      ids = base.includes(shelf.id) ? base.filter(id => id !== shelf.id) : [...base, shelf.id];
      anchor = shelf.id;
    } else {
      ids = [shelf.id];
      anchor = shelf.id;
    }
    app.selectShelves(ids, shelf.id);
  }

  function rowMenu(event, row, shelf) {
    event.preventDefault();
    event.stopPropagation();
    app.showObjectMenu({
      surface: shelf.lifecycle === 'deleted' ? 'deletedRow' : 'row', shelfId: shelf.id,
      point: event.type === 'contextmenu' ? [event.clientX, event.clientY] : undefined,
      trigger: event.currentTarget === row ? row : event.currentTarget,
    });
  }

  function shelfRow(shelf, state, cleanupState) {
    const { selectedIds, hoveredShelfId, shelfLabels } = state;
    const isActive = shelf.lifecycle === 'active';
    const isDeleted = shelf.lifecycle === 'deleted';
    const status = statusText(isActive ? shelf.reviewState : shelf.lifecycle);
    const label = shelfLabels?.byShelf?.get(shelf.id);
    const rackCode = label?.rackCode;
    const businessFaces = shelfBusinessFaceLines(label?.business);
    const businessTitle = [shelfFaceModeLabel(label?.faceMode ?? shelf.faceMode),
      ...(businessFaces.length ? businessFaces : [shelf.businessCode])].filter(Boolean).join('\n');
    const row = element('div', {
      className: 'shelf-row' + (selectedIds.includes(shelf.id) ? ' selected' : '') + (hoveredShelfId === shelf.id ? ' hovered' : ''),
      tabindex: '0', 'data-shelf-id': shelf.id, 'data-display-code': shelf.displayCode, 'data-lifecycle': shelf.lifecycle,
      'aria-selected': String(selectedIds.includes(shelf.id)), role: 'option',
    }, element('span', { className: 'shelf-rack-code', title: rackCode }, rackCode ?? '—'),
    element('span', { title: shelf.displayCode }, shelf.displayCode),
    element('span', { title: businessTitle }, shelf.businessCode ?? '—'),
    element('span', { className: shelf.reviewState === 'pending' && isActive ? 'pending' : '' }, status));
    const openMenu = event => rowMenu(event, row, shelf);
    if (isActive || isDeleted) row.addEventListener('contextmenu', openMenu);
    if (isActive) {
      row.addEventListener('click', event => { if (!event.target.closest('button')) selectShelf(shelf, event); });
      row.addEventListener('dblclick', event => { if (!event.target.closest('button')) void app.run('shelf.locate', { shelfId: shelf.id }); });
      row.addEventListener('pointerenter', () => app.hoverShelf(shelf.id));
      row.addEventListener('pointerleave', () => app.hoverShelf(null));
      row.append(button('⋯', openMenu, { 'data-row-menu': true, 'aria-label': shelf.displayCode + ' 更多操作' }));
    } else if (isDeleted) {
      row.append(element('div', { className: 'deleted-row-actions' },
        button('↶', undefined, { 'data-row-menu': true, 'data-command': 'shelf.restoreDeleted',
          'data-target-shelf-id': shelf.id, disabled: !cleanupState.enabled,
          'aria-label': '恢复 ' + shelf.displayCode, title: cleanupState.reason || '恢复书架…' }),
        button('⋯', openMenu, { 'data-deleted-row-menu': true, 'aria-label': shelf.displayCode + ' 更多操作' })));
    } else {
      row.append(button('↶', () => app.openRestore(shelf.id), {
        'data-row-menu': true, 'aria-label': '恢复 ' + shelf.displayCode,
      }));
    }
    return row;
  }

  function renderShelfRows() {
    if (!activeList) return;
    const state = app.context();
    const { snapshot, shelfLabels } = state;
    const shelves = snapshot?.shelves ?? [];
    const active = shelves.filter(shelf => shelf.lifecycle === 'active');
    const reviewed = active.filter(shelf => shelf.reviewState === 'reviewed').length;
    meter.max = Math.max(active.length, 1);
    meter.value = reviewed;
    meterLabel.textContent = `已复核 ${reviewed} / ${active.length}`;
    const term = query.trim().normalize('NFKC').toLowerCase();
    const list = shelves.filter(shelf => {
      if (['deleted', 'merged'].includes(review)) {
        if (shelf.lifecycle !== review) return false;
      } else if (shelf.lifecycle !== 'active' || (review !== 'all' && shelf.reviewState !== review)) return false;
      if (area === 'unassigned' && shelf.regionId) return false;
      if (area && area !== 'unassigned' && shelf.regionId !== area) return false;
      const label = shelfLabels?.byShelf?.get(shelf.id);
      return !term || [label?.rackCode, shelf.displayCode]
        .some(code => code?.normalize('NFKC').toLowerCase().includes(term)) ||
        matchesShelfBusinessQuery(shelf, label, term);
    });
    if (sort === 'code') list.sort((a, b) => a.displayCode.localeCompare(b.displayCode, 'zh-CN', { numeric: true }));
    if (sort === 'region' && shelfLabels?.ok) {
      const ordered = [...shelfLabels.byRegion.values()].flatMap(region => region.shelfIds);
      const index = new Map(ordered.map((id, i) => [id, i]));
      list.sort((a, b) => (index.get(a.id) ?? ordered.length) - (index.get(b.id) ?? ordered.length));
    }
    visible = list.map(shelf => shelf.id);
    const currentRow = document.activeElement?.closest?.('[data-shelf-id]');
    const focusedId = currentRow?.dataset.shelfId;
    const focusedMore = document.activeElement?.matches?.('[data-row-menu]');
    const focusedDeletedMenu = document.activeElement?.matches?.('[data-deleted-row-menu]');
    const scroll = activeList.scrollTop;
    const cleanupState = review === 'deleted' ? commandState('shelf.clearDeleted', state) : null;
    shelfRoot.classList.toggle('show-deleted-shelves', Boolean(cleanupState));
    deletedCleanup.hidden = !cleanupState;
    if (cleanupState) {
      const control = deletedCleanup.firstElementChild;
      control.disabled = !cleanupState.enabled;
      control.title = cleanupState.reason || cleanupState.label;
    }
    activeList.replaceChildren(...list.slice(0, limit).map(shelf => shelfRow(shelf, state, cleanupState)));
    if (!list.length) activeList.append(element('p', { className: 'muted' }, '没有符合条件的书架。'));
    if (list.length > limit) activeList.append(button('显示更多书架', () => { limit += CHUNK; renderShelfRows(); }));
    activeList.scrollTop = scroll;
    if (focusedId) {
      const target = findRow(focusedId);
      const action = focusedMore ? '[data-row-menu]' : focusedDeletedMenu ? '[data-deleted-row-menu]' : null;
      (action ? target?.querySelector(action) : target)?.focus({ preventScroll: true });
    }
    heading.textContent = '书架清单';
  }

  function findRow(id) { return activeList?.querySelector(`[data-shelf-id="${CSS.escape(id)}"]`); }

  function ensureShelfStructure() {
    if (shelfRoot && root.firstChild === shelfRoot) return;
    const find = input('按架号、系统号或业务编号筛选', { placeholder: '搜索架号、系统号或业务编号', value: query });
    const reviewControl = select('按复核状态筛选', statuses, review);
    regionsControl = select('按区域筛选', [['', '全部区域'], ['unassigned', '未分配']], area);
    const sortControl = select('清单排序', [['map', '地图顺序'], ['code', '系统号'], ['region', '区域排号']], sort);
    const more = button('多选', () => {
      multiselect = !multiselect;
      more.setAttribute('aria-pressed', String(multiselect));
    }, { 'aria-pressed': String(multiselect) });
    const setFilter = () => {
      query = find.value;
      review = reviewControl.value;
      area = regionsControl.value;
      sort = sortControl.value;
      limit = CHUNK;
      renderShelfRows();
      activeList.scrollTop = 0;
    };
    find.addEventListener('input', setFilter);
    for (const control of [reviewControl, regionsControl, sortControl]) control.addEventListener('change', setFilter);
    heading = element('h2', {}, '书架清单');
    meter = element('progress', { 'aria-label': '书架复核进度' });
    meterLabel = element('span');
    deletedCleanup = element('div', { className: 'shelf-cleanup form-row', hidden: true },
      button('清空已删除…', undefined, { 'data-command': 'shelf.clearDeleted' }));
    activeList = element('div', { className: 'shelf-scroll', role: 'listbox', 'aria-label': '书架清单', 'aria-multiselectable': 'true' });
    shelfRoot = element('div', { className: 'shelf-content' },
      element('div', { className: 'inspector-heading' }, heading, more),
      element('div', { className: 'review-meter' }, meterLabel, meter), find,
      element('div', { className: 'shelf-filters' }, reviewControl, regionsControl, sortControl),
      deletedCleanup,
      element('div', { className: 'shelf-head' }, ['架号', '系统号', '业务编号', '状态', '']
        .map(label => element('span', { title: label }, label))),
      activeList);
    root.replaceChildren(shelfRoot);
  }

  function regionCard(region, active, shelves, labels, regionsById) {
    const numbering = labels?.byRegion?.get(region.id);
    const prefix = numbering?.effectivePrefix ?? region.prefix;
    const source = regionsById.get(region.rule.continueFromRegionId);
    const members = numbering?.shelfIds ?? [...shelves.values()].filter(shelf => shelf.regionId === region.id)
      .map(shelf => shelf.id);
    const range = numbering?.startRack == null ? '' : ' · ' + [
      numbering.startRack, numbering.endRack,
    ].map(rack => prefix + rack + '架').join('–');
    const continuation = source ? ' · 接续 ' + source.displayCode : '';
    const business = region.businessCode ? ' · 业务编号 ' + region.businessCode : '';
    const card = button([element('strong', {}, region.displayCode), element('span', { title: region.name }, region.name),
      element('small', {}, members.length + ' 架' + range + continuation + business)], () => app.selectRegion(region.id),
    { className: 'region-card' + (active ? ' selected' : ''), 'data-region-id': region.id, 'aria-pressed': String(active) });
    card.addEventListener('contextmenu', event => {
      event.preventDefault();
      event.stopPropagation();
      app.showRegionMenu(region.id, [event.clientX, event.clientY]);
    });
    if (!members.length) return card;
    const list = element('ul', { className: 'region-member-list' });
    const details = element('details', { className: 'region-members', open: expandedRegions.has(region.id) },
      element('summary', {}, '查看成员'), list);
    function renderMembers() {
      if (list.childElementCount) return;
      for (const id of members) {
        const shelf = shelves.get(id);
        if (!shelf) continue;
        const rackCode = labels?.byShelf?.get(id)?.rackCode;
        list.append(element('li', {}, button([rackCode, shelf.displayCode].filter(Boolean).join(' · '),
          () => app.run('shelf.locate', { shelfId: id }), { 'data-region-member': id })));
      }
    }
    if (details.open) renderMembers();
    details.addEventListener('toggle', () => {
      if (!details.isConnected) return;
      if (details.open) {
        expandedRegions.add(region.id);
        renderMembers();
      } else expandedRegions.delete(region.id);
    });
    return element('article', {}, card, details);
  }

  function renderRegions(state) {
    const scope = JSON.stringify([state.sessionId, state.versionId]);
    const regions = state.snapshot?.regions ?? [];
    const active = regions.find(region => region.id === state.selectedRegionId);
    const key = JSON.stringify([scope, state.status, state.revision, state.selectedRegionId, active?.businessCode, state.readOnly]);
    if (key === regionFormKey) return;
    regionFormKey = key;
    if (scope !== regionScope) {
      regionScope = scope;
      expandedRegions.clear();
    }
    shelfRoot = undefined;
    activeList = undefined;
    const list = element('div', { className: 'region-scroll' });
    const shelves = new Map((state.snapshot?.shelves ?? []).filter(shelf => shelf.lifecycle === 'active')
      .map(shelf => [shelf.id, shelf]));
    const regionsById = new Map(regions.map(region => [region.id, region]));
    for (const region of regions) list.append(regionCard(region, region === active, shelves, state.shelfLabels, regionsById));
    const action = (id, label) => {
      const entry = commandState(id, state);
      return button(label ?? entry.label, undefined,
        { 'data-command': id, disabled: !entry.enabled, title: entry.reason || entry.label });
    };
    if (active) list.append(element('section', { className: 'region-form form-stack', 'aria-label': '区域功能' },
      element('div', { className: 'form-row' }, action('region.businessCode')),
      element('div', { className: 'form-row' }, action('region.settings'), action('region.boundary'),
        action('region.layout', '成组排布…'), action('region.orderMenu'), action('region.remove')),
      element('div', { className: 'form-row' }, action('region.json'), action('region.png'))));
    else if (!regions.length) list.append(element('p', { className: 'muted' }, '暂无已标注区域。'));
    root.replaceChildren(element('div', { className: 'inspector-heading region-heading' },
      element('h2', {}, '区域清单'), element('div', { className: 'form-row' },
        action('region.regroup', '整图重新划区'), action('region.new', '＋ 新建'))), list);
  }

  function render() {
    for (const tab of tabs.querySelectorAll('button')) tab.setAttribute('aria-selected', String(tab.dataset.tab === page));
    const state = app.context();
    if (page === 'regions') return renderRegions(state);
    regionFormKey = undefined;
    ensureShelfStructure();
    const choices = [['', '全部区域'], ['unassigned', '未分配'],
      ...(state.snapshot?.regions ?? []).map(region => [region.id, region.displayCode + ' ' + region.name])];
    if (![...regionsControl.options].every((option, i) => option.value === choices[i]?.[0] &&
        option.text === choices[i]?.[1]) || regionsControl.options.length !== choices.length) {
      regionsControl.replaceChildren(...choices.map(([id, title]) => element('option', { value: id }, title)));
      if (!choices.some(([id]) => id === area)) area = '';
      regionsControl.value = area;
    }
    renderShelfRows();
  }

  function updateSelection() {
    const state = app.context();
    for (const row of activeList?.children ?? []) if (row.dataset.shelfId) {
      const selected = state.selectedIds.includes(row.dataset.shelfId);
      row.classList.toggle('selected', selected);
      row.classList.toggle('hovered', state.hoveredShelfId === row.dataset.shelfId);
      row.setAttribute('aria-selected', String(selected));
    }
  }

  function reveal(id) {
    if (page !== 'shelves') setPage('shelves');
    const index = visible.indexOf(id);
    if (index < 0) return;
    if (index >= limit) { limit = Math.ceil((index + 1) / CHUNK) * CHUNK; renderShelfRows(); }
    findRow(id)?.scrollIntoView({ block: 'nearest' });
  }

  tabs.addEventListener('click', event => { if (event.target.dataset.tab) setPage(event.target.dataset.tab); });
  return { render, setPage, visible: () => visible, updateSelection, reveal };
}
