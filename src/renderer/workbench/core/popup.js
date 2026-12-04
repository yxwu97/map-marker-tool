import { openCommandList, placeMenu, searchCommands } from '../../commands/index.js';
import { byId, button, element, focusReturn, input } from './dom.js';

export function createPopups(workbench) {
  const paletteLayer = byId('palette-layer');
  const menuLayer = byId('menu-layer');
  const modalLayer = byId('modal-layer');
  const modals = [];
  let menu;

  function renderChoices(list, entries, controller) {
    list.replaceChildren();
    for (const [index, entry] of entries.entries()) {
      const row = button(element('span', {}, entry.label), () => controller.execute(index), {
        className: 'command-entry',
        'data-command-item': entry.id,
        'data-object-id': entry.target?.shelfId,
        'aria-disabled': String(!entry.enabled),
        title: entry.reason || entry.label,
      });
      if (entry.shortcut || entry.reason) row.append(element('small', {}, entry.reason || entry.shortcut));
      row.addEventListener('pointermove', () => controller.select(index));
      list.append(row);
    }
  }

  function showCommands(layer, list, firstEntries, trigger) {
    menu?.dismiss();
    const controller = openCommandList({
      entries: [],
      trigger: typeof trigger === 'function' ? trigger : focusReturn(trigger),
      run: entry => workbench.run(entry),
      close() {
        layer.hidden = true;
        layer.replaceChildren();
        menu = null;
      },
      onHighlight(index) {
        for (let i = 0; i < list.children.length; i++) list.children[i].classList.toggle('active', i === index);
        list.children[index]?.scrollIntoView({ block: 'nearest' });
      },
      onDisabled: reason => workbench.notify(reason, { error: true }),
    });
    function setEntries(entries) {
      renderChoices(list, entries, controller);
      controller.setEntries(entries);
    }
    setEntries(firstEntries);
    layer.hidden = false;
    menu = controller;
    return { controller, setEntries };
  }

  function openPalette(trigger = document.activeElement) {
    menu?.dismiss();
    const context = workbench.context();
    const search = input('搜索命令或对象', { placeholder: '输入动作或对象，例如「编辑四角」或「S006」' });
    const entries = element('div', { className: 'command-entries' });
    const selected = context.snapshot?.shelves.filter(shelf => context.selectedIds.includes(shelf.id)).map(shelf => shelf.displayCode);
    const contextLine = [context.map?.name, context.version?.versionLabel, selected?.length ? '已选 ' + selected.join('、') : null]
      .filter(Boolean).join('  /  ');
    const panel = element('section', { id: 'command-palette', role: 'dialog', 'aria-label': '命令面板' },
      element('div', { className: 'palette-search' }, element('span', {}, '⌕'), search,
        button('Esc', () => menu?.dismiss(), { 'aria-label': '关闭命令面板' })),
      element('p', { className: 'palette-context' }, '当前上下文', element('span', {}, contextLine || '项目中心')),
      entries, element('div', { className: 'palette-footer' }, '↑ ↓ 选择　 Enter 打开或执行　 Esc 关闭'));
    paletteLayer.replaceChildren(panel);
    const resolveEntries = () => searchCommands(search.value, workbench.context());
    const popup = showCommands(paletteLayer, entries, resolveEntries(), trigger);
    search.addEventListener('input', () => popup.setEntries(resolveEntries()));
    search.focus();
  }

  function openMenu(entries, { point, trigger = document.activeElement, heading } = {}) {
    if (!entries.length) return;
    menu?.dismiss();
    const list = element('div');
    const panel = element('section', { className: 'context-menu', role: 'group', 'aria-label': '上下文操作', tabindex: '-1' },
      heading ? element('header', {}, heading) : null, list);
    menuLayer.replaceChildren(panel);
    showCommands(menuLayer, list, entries, trigger);
    const bounds = panel.getBoundingClientRect();
    const { left, top, maxWidth, maxHeight } = placeMenu(point, bounds,
      { left: 5, top: 41, right: innerWidth - 5, bottom: innerHeight - 5 });
    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
    panel.style.maxWidth = maxWidth + 'px';
    panel.style.maxHeight = maxHeight + 'px';
    panel.focus({ preventScroll: true });
  }

  function openModal({ title, body, actions, narrow = false, className = '', onClose, onEscape }) {
    menu?.dismiss();
    const trigger = focusReturn();
    const header = element('div', { className: 'modal-heading' }, element('h2', {}, title),
      button('×', () => onEscape ? onEscape(dismiss) : dismiss(), { className: 'icon', 'aria-label': '关闭' }));
    const panel = element('section', {
      className: 'modal-panel ' + className + (narrow ? ' narrow' : ''),
      role: 'dialog', 'aria-label': title, 'aria-modal': 'true', tabindex: '-1',
    }, header, element('div', { className: 'modal-body' }, body),
    actions ? element('footer', { className: 'dialog-actions' }, actions) : null);
    const current = { panel, dismiss, onEscape };
    function dismiss() {
      const index = modals.indexOf(current);
      if (index < 0) return false;
      modals.splice(index, 1);
      panel.remove();
      const next = modals.at(-1);
      if (next) next.panel.hidden = false;
      else modalLayer.hidden = true;
      onClose?.();
      trigger()?.focus({ preventScroll: true });
      return true;
    }
    const previous = modals.at(-1);
    if (previous) previous.panel.hidden = true;
    modals.push(current);
    modalLayer.append(panel);
    modalLayer.hidden = false;
    (panel.querySelector('input:not([disabled]), select:not([disabled]), [autofocus]') ?? panel).focus({ preventScroll: true });
    return { panel, close: dismiss };
  }

  function modalKey(event) {
    const active = modals.at(-1);
    if (!active) return false;
    if (event.key === 'Escape' && !event.isComposing) {
      if (active.onEscape) active.onEscape(active.dismiss);
      else active.dismiss();
      event.preventDefault();
      return true;
    }
    if (event.key === 'Tab') {
      const focusable = [...active.panel.querySelectorAll('input, select, textarea, button, [tabindex="0"]')]
        .filter(node => !node.disabled && node.getClientRects().length);
      const edge = event.shiftKey ? focusable[0] : focusable.at(-1);
      if (document.activeElement === edge) {
        const next = event.shiftKey ? focusable.at(-1) : focusable[0];
        next?.focus();
        event.preventDefault();
        return true;
      }
    }
    return false;
  }

  for (const layer of [paletteLayer, menuLayer]) {
    layer.addEventListener('pointerdown', event => {
      if (event.target === layer) {
        event.preventDefault();
        menu?.dismiss();
      }
    });
  }
  return { openPalette, openMenu, openModal, modalKey, get menu() { return menu; }, get hasModal() { return Boolean(modals.length); } };
}
