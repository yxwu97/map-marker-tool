import { button, element } from './dom.js';

export function floatingPanelHeader(title, close) {
  return element('header', { className: 'floating-panel-header' },
    element('h2', {}, title),
    button('×', close, { className: 'icon', 'aria-label': '关闭' }));
}

function placePanel(panel, viewport, left, top) {
  const x = Math.max(0, Math.min(left, viewport.clientWidth - panel.offsetWidth));
  const y = Math.max(0, Math.min(top, viewport.clientHeight - panel.offsetHeight));
  Object.assign(panel.style, { left: x + 'px', top: y + 'px', right: 'auto', bottom: 'auto' });
}

export function constrainFloatingPanels(viewport) {
  if (!viewport.clientWidth || !viewport.clientHeight) return;
  const bounds = viewport.getBoundingClientRect();
  for (const panel of viewport.querySelectorAll('.floating-panel')) {
    const rect = panel.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    if (rect.left < bounds.left || rect.right > bounds.right ||
        rect.top < bounds.top || rect.bottom > bounds.bottom) {
      placePanel(panel, viewport, rect.left - bounds.left, rect.top - bounds.top);
    }
  }
}

export function bindFloatingPanel(panel, viewport) {
  const header = panel.querySelector('.floating-panel-header');
  let drag;
  header.addEventListener('pointerdown', event => {
    if (drag || event.button !== 0 || event.target.closest('button')) return;
    const rect = panel.getBoundingClientRect();
    drag = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
    header.setPointerCapture(drag.id);
    event.preventDefault();
  });
  header.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId || !panel.offsetWidth || !panel.offsetHeight) return;
    const bounds = viewport.getBoundingClientRect();
    placePanel(panel, viewport, event.clientX - bounds.left - drag.x, event.clientY - bounds.top - drag.y);
  });
  function endDrag(event) {
    if (event.pointerId !== drag?.id) return;
    drag = undefined;
    if (header.hasPointerCapture(event.pointerId)) header.releasePointerCapture(event.pointerId);
  }
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) header.addEventListener(name, endDrag);
}
