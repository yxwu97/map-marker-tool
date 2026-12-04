import { computeRegionalNumbering, snapshotGeometry } from '../../../shared/annotations/index.js';
import { mapMetrics } from '../../../shared/map/index.js';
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
  let heading;
  let meter;
  let meterLabel;
  let multiselect = false;
  let regionFormKey;

  function labelId(shelf) { return [shelf.displayCode, shelf.businessCode].filter(Boolean).join(' · '); }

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
      surface: 'row', shelfId: shelf.id,
      point: event.type === 'contextmenu' ? [event.clientX, event.clientY] : undefined,
      trigger: event.currentTarget === row ? row : event.currentTarget,
    });
  }

  function renderShelfRows() {
    if (!activeList) return;
    const state = app.context();
    const { snapshot, selectedIds, hoveredShelfId } = state;
    const shelves = snapshot?.shelves ?? [];
    const active = shelves.filter(shelf => shelf.lifecycle === 'active');
    const reviewed = active.filter(shelf => shelf.reviewState === 'reviewed').length;
    meter.max = Math.max(active.length, 1);
    meter.value = reviewed;
    meterLabel.textContent = `已复核 ${reviewed} / ${active.length}`;
    const term = query.trim().normalize('NFKC').toLowerCase();
    const regions = new Map(snapshot?.regions.map(region => [region.id, region.displayCode]) ?? []);
    let list = shelves.filter(shelf => {
      if (['deleted', 'merged'].includes(review)) {
        if (shelf.lifecycle !== review) return false;
      } else if (shelf.lifecycle !== 'active' || (review !== 'all' && shelf.reviewState !== review)) return false;
      if (area === 'unassigned' && shelf.regionId) return false;
      if (area && area !== 'unassigned' && shelf.regionId !== area) return false;
      return !term || labelId(shelf).normalize('NFKC').toLowerCase().includes(term);
    });
    if (sort === 'code') list.sort((a, b) => a.displayCode.localeCompare(b.displayCode, 'zh-CN', { numeric: true }));
    if (sort === 'region' && snapshot?.shelves.length) {
      const geometry = snapshotGeometry(snapshot);
      const numbering = computeRegionalNumbering(geometry.regions, geometry.shelves, mapMetrics(state.parse));
      if (numbering.ok) {
        const ordered = [...numbering.byRegion.values()].flatMap(region => region.shelfIds).concat(numbering.unassignedIds);
        const index = new Map(ordered.map((id, i) => [id, i]));
        list.sort((a, b) => (index.get(a.id) ?? Infinity) - (index.get(b.id) ?? Infinity));
      }
    }
    visible = list.map(shelf => shelf.id);
    const currentRow = document.activeElement?.closest?.('[data-shelf-id]');
    const focusedId = currentRow?.dataset.shelfId;
    const focusedMore = document.activeElement?.matches?.('[data-row-menu]');
    const scroll = activeList.scrollTop;
    activeList.replaceChildren(...list.slice(0, limit).map(shelf => {
      const isActive = shelf.lifecycle === 'active';
      const status = isActive ? statusText(shelf.reviewState) : statusText(shelf.lifecycle);
      const row = element('div', {
        className: 'shelf-row' + (selectedIds.includes(shelf.id) ? ' selected' : '') + (hoveredShelfId === shelf.id ? ' hovered' : ''),
        tabindex: '0', 'data-shelf-id': shelf.id, 'data-display-code': shelf.displayCode,
        'aria-selected': String(selectedIds.includes(shelf.id)), role: 'option',
      }, element('span', {}, shelf.displayCode), element('span', { title: shelf.businessCode ?? '' }, shelf.businessCode ?? '—'),
      element('span', {}, regions.get(shelf.regionId) ?? '—'),
      element('span', { className: shelf.reviewState === 'pending' && isActive ? 'pending' : '' }, status));
      row.append(button(isActive ? '⋯' : '↶', event => isActive ? rowMenu(event, row, shelf) : app.openRestore(shelf.id), {
        'data-row-menu': true, 'aria-label': isActive ? shelf.displayCode + ' 更多操作' : '恢复 ' + shelf.displayCode,
      }));
      if (isActive) {
        row.addEventListener('click', event => { if (!event.target.closest('button')) selectShelf(shelf, event); });
        row.addEventListener('dblclick', event => { if (!event.target.closest('button')) void app.run('shelf.locate', { shelfId: shelf.id }); });
        row.addEventListener('contextmenu', event => rowMenu(event, row, shelf));
        row.addEventListener('pointerenter', () => app.hoverShelf(shelf.id));
        row.addEventListener('pointerleave', () => app.hoverShelf(null));
      }
      return row;
    }));
    if (!list.length) activeList.append(element('p', { className: 'muted' }, '没有符合条件的书架。'));
    if (list.length > limit) activeList.append(button('显示更多书架', () => { limit += CHUNK; renderShelfRows(); }));
    activeList.scrollTop = scroll;
    if (focusedId) {
      const target = findRow(focusedId);
      (focusedMore ? target?.querySelector('[data-row-menu]') : target)?.focus({ preventScroll: true });
    }
    heading.textContent = '书架清单';
  }

  function findRow(id) { return activeList?.querySelector(`[data-shelf-id="${CSS.escape(id)}"]`); }

  function ensureShelfStructure() {
    if (shelfRoot && root.firstChild === shelfRoot) return;
    const find = input('筛选书架编号或业务编号', { placeholder: '搜索书架编号或业务编号', value: query });
    const reviewControl = select('按复核状态筛选', statuses, review);
    regionsControl = select('按区域筛选', [['', '全部区域'], ['unassigned', '未分配']], area);
    const sortControl = select('清单排序', [['map', '地图顺序'], ['code', '书架编号'], ['region', '区域排号']], sort);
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
    activeList = element('div', { className: 'shelf-scroll', role: 'listbox', 'aria-label': '书架清单', 'aria-multiselectable': 'true' });
    shelfRoot = element('div', { className: 'shelf-content' },
      element('div', { className: 'inspector-heading' }, heading, more),
      element('div', { className: 'review-meter' }, meterLabel, meter), find,
      element('div', { className: 'shelf-filters' }, reviewControl, regionsControl, sortControl),
      element('div', { className: 'shelf-head' }, ['架号', '业务编号', '区域', '状态', ''].map(label => element('span', {}, label))),
      activeList);
    root.replaceChildren(shelfRoot);
  }

  function render() {
    for (const tab of tabs.querySelectorAll('button')) tab.setAttribute('aria-selected', String(tab.dataset.tab === page));
    const state = app.context();
    if (page === 'regions') {
      const key = JSON.stringify([state.versionId, state.revision, state.selectedRegionId, state.readOnly]);
      if (key === regionFormKey) return;
      regionFormKey = key;
      shelfRoot = undefined;
      activeList = undefined;
      const regions = state.snapshot?.regions ?? [];
      const list = element('div', { className: 'region-scroll' });
      const active = regions.find(region => region.id === state.selectedRegionId);
      for (const region of regions) {
        const count = state.snapshot.shelves.filter(shelf => shelf.regionId === region.id && shelf.lifecycle === 'active').length;
        list.append(button([element('strong', {}, region.displayCode), element('span', {}, region.name),
          element('small', {}, count + ' 架')], () => app.selectRegion(region.id),
        { className: 'region-card' + (region === active ? ' selected' : '') }));
      }
      if (active) list.append(app.regionInspector(active));
      else if (!regions.length) list.append(element('p', { className: 'muted' }, '暂无已标注区域。'));
      root.replaceChildren(element('div', { className: 'inspector-heading' }, element('h2', {}, '区域清单'),
        button('＋ 新建', () => app.run('region.new'), { disabled: state.status !== 'draft' || state.readOnly })), list);
      return;
    }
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
