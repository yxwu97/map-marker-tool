const isKey = (event, value) => event.key?.toLocaleLowerCase() === value.toLocaleLowerCase();

function consume(event) {
  event.preventDefault();
  event.stopPropagation?.();
  return true;
}

export function isTextEditing(target) {
  const tag = target?.tagName?.toUpperCase();
  if (target?.isContentEditable || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return tag === 'INPUT' && !['button', 'checkbox', 'file', 'image', 'radio', 'range', 'reset', 'submit']
    .includes(target.type);
}

/** Route keys after the active dialog/menu, preserving typing and local editor keys. */
export function handleWorkbenchKey(event, {
  run,
  popup,
  modal = false,
  editorActive = false,
  onEditorKey,
  cancelEditor,
  getFocusedRow,
  openRowMenu,
  getContext,
}) {
  if (event.defaultPrevented || event.isComposing || event.key === 'Process') return false;
  const mod = (event.metaKey || event.ctrlKey) && !event.altKey;
  const save = mod && isKey(event, 's');
  if (popup?.handleKey(event)) return true;
  if (popup || modal) {
    if (save) return consume(event);
    return false;
  }
  if (save) {
    if (!event.repeat) run(event.shiftKey ? 'project.saveAs' : 'draft.save');
    return consume(event);
  }
  const text = isTextEditing(event.target);
  if (text && !isKey(event, 'escape')) return false;
  if (editorActive && isKey(event, 'escape')) {
    if (onEditorKey?.(event)) return consume(event);
    if (!cancelEditor) return false;
    cancelEditor();
    return consume(event);
  }
  if (text) return false;
  if (editorActive && onEditorKey?.(event)) return consume(event);

  let commandId;
  if (mod && !event.shiftKey && isKey(event, 'k')) commandId = 'command.open';
  if (mod && !event.shiftKey && isKey(event, 'z')) commandId = 'draft.undo';
  if (mod && (event.shiftKey && isKey(event, 'z') || !event.shiftKey && isKey(event, 'y'))) commandId = 'draft.redo';
  if (!mod && !event.altKey && event.shiftKey && isKey(event, 'f10')) {
    const row = getFocusedRow?.(event);
    if (!row || !openRowMenu) return false;
    openRowMenu(row);
    return consume(event);
  }
  if (!mod && !event.altKey && !event.shiftKey) {
    if (isKey(event, 'f2')) commandId = 'shelf.editCorners';
    if (isKey(event, 'enter') && !event.target?.closest?.('button,a[href],[role="button"]')) commandId = 'shelf.reviewNext';
    if (isKey(event, 'escape') && getContext?.().selectedIds?.length) commandId = 'selection.clear';
  }
  if (!commandId) return false;
  if (!event.repeat) run(commandId);
  return consume(event);
}

/** Use the same focus and keyboard lifecycle for a context menu and the palette. */
export function openCommandList({ entries, trigger, run, close, onHighlight = () => {}, onDisabled = () => {} }) {
  let items = entries;
  let active = -1;
  let closed = false;

  function select(index) {
    active = index >= 0 && index < items.length ? index : -1;
    onHighlight(active, items[active]);
  }

  function setEntries(next) {
    items = next;
    const first = items.findIndex(item => item.enabled);
    select(first < 0 && items.length ? 0 : first);
  }

  function restoreFocus() {
    const element = typeof trigger === 'function' ? trigger() : trigger;
    if (element?.isConnected !== false) element?.focus?.({ preventScroll: true });
  }

  function dismiss() {
    if (closed) return;
    closed = true;
    close();
    restoreFocus();
  }

  function execute(index = active) {
    if (closed || !items[index]) return;
    const entry = items[index];
    if (!entry.enabled) {
      onDisabled(entry.reason, entry);
      return { ok: false, reason: entry.reason };
    }
    // Restore the trigger before dispatch. An editor opened by the command can
    // then take focus and uses the same trigger as its own return target.
    dismiss();
    return run(entry);
  }

  setEntries(items);
  return {
    get activeIndex() { return active; },
    setEntries,
    select,
    execute,
    dismiss,
    handleKey(event) {
      if (closed || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return false;
      if (isKey(event, 'escape')) dismiss();
      else if (isKey(event, 'enter')) execute();
      else if (isKey(event, 'arrowup') || isKey(event, 'arrowdown')) {
        const step = isKey(event, 'arrowup') ? -1 : 1;
        if (items.length) select((active + step + items.length) % items.length);
      } else return false;
      return consume(event);
    },
  };
}

export function placeMenu([x, y], { width, height }, { left, top, right, bottom }) {
  const maxWidth = right - left;
  const maxHeight = bottom - top;
  const w = Math.min(width, maxWidth);
  const h = Math.min(height, maxHeight);
  return {
    left: Math.max(left, Math.min(right - w, x + w > right ? x - w : x)),
    top: Math.max(top, Math.min(bottom - h, y + h > bottom ? y - h : y)),
    maxWidth,
    maxHeight,
  };
}
