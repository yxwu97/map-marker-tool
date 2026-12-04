export const byId = id => document.getElementById(id);

export function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    if (name === 'className') node.className = value;
    else if (name === 'value') node.value = value;
    else if (name.startsWith('on') && typeof value === 'function') {
      node.addEventListener(name.slice(2).toLowerCase(), value);
    } else node.setAttribute(name, value === true ? '' : String(value));
  }
  node.append(...children.flat(Infinity).filter(child => child !== undefined && child !== null && child !== false));
  return node;
}

export const button = (label, onclick, attributes = {}) =>
  element('button', { type: 'button', onclick, ...attributes }, label);

export function input(label, attributes = {}) {
  return element('input', { 'aria-label': label, ...attributes });
}

export function field(label, control, help) {
  return element('label', { className: 'field' }, element('span', {}, label), control,
    help ? element('small', {}, help) : null);
}

export function select(label, choices, value) {
  const control = element('select', { 'aria-label': label }, choices.map(([id, name]) =>
    element('option', { value: id }, name)));
  control.value = value ?? '';
  return control;
}

export const optionNumber = (value, precision = 3) => typeof value === 'number' ? value.toFixed(precision) : '—';

export function describeIssues(issues = []) {
  return [...new Set(issues.map(issue => issue.message))].join('　');
}

export function focusReturn(node = document.activeElement) {
  const row = node?.closest?.('[data-shelf-id]');
  const more = node?.matches?.('[data-row-menu]');
  const selector = row ? `[data-shelf-id="${CSS.escape(row.dataset.shelfId)}"]` + (more ? ' [data-row-menu]' : '') : null;
  return () => node?.isConnected ? node : selector ? document.querySelector(selector) : null;
}
