import { byId, button, element, field, input } from '../core/dom.js';

function lineDrawing(viewBox, paths) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  for (const d of paths) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

function mapWatermark() {
  const svg = lineDrawing('0 0 840 460', [
    'M24 28H766V110H818V428H554V390H24ZM38 42H752V124H804V414H568V376H38Z',
    'M38 144H186M220 144H334V42M38 256H162M194 256H334V174M334 269V376M334 255H566V220M568 269V376M566 124H470V42M566 156V42M568 255H804',
    'M63 66h91v56H63zM174 66h131v56H174zM62 167h102v26H62zM62 207h102v26H62zM207 167h101v26H207zM207 207h101v26H207z',
    'M65 284h56v63H65zM147 284h56v63H147zM229 284h56v63H229zM386 75h42v61H386zM386 161h42v61H386z',
    'M382 283h60v62h-60zM465 283h60v62h-60zM602 153h30v70h-30zM654 153h30v70h-30zM706 153h30v70h-30zM758 153h28v70h-28z',
    'M609 282h149v21H609zM609 324h149v21H609zM609 365h149v21H609zM632 282v104M666 282v104M700 282v104M734 282v104',
  ]);
  return element('div', { className: 'hub-map-watermark', 'aria-hidden': 'true' }, svg);
}

function settingsButton(workbench) {
  const icon = lineDrawing('0 0 24 24', [
    'M10 3h4l.6 2.7 2 .9 2.4-1.3 2 3.5-2 1.8v2.8l2 1.8-2 3.5-2.4-1.3-2 .9-.6 2.7h-4l-.6-2.7-2-.9-2.4 1.3-2-3.5 2-1.8v-2.8l-2-1.8 2-3.5 2.4 1.3 2-.9Z',
    'M15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z',
  ]);
  icon.setAttribute('width', '17');
  icon.setAttribute('height', '17');
  icon.setAttribute('stroke-width', '1.5');
  icon.setAttribute('stroke-linejoin', 'round');
  return button(icon, () => openHubSettings(workbench), {
    id: 'hub-settings', className: 'icon hub-settings-btn', title: '默认位置设置', 'aria-label': '默认位置设置',
  });
}

function openedTime(value) {
  const date = new Date(value ?? NaN);
  if (!Number.isFinite(date.getTime())) return '—';
  const two = number => String(number).padStart(2, '0');
  return `${date.getFullYear()}/${two(date.getMonth() + 1)}/${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

function openHubSettings(workbench, onChanged = () => {}) {
  const directory = input('当前项目默认地址', { id: 'hub-default-project-dir', readonly: true });
  const error = element('p', { className: 'form-error', role: 'status' });
  const choose = button('选择位置…', pick, { className: 'primary', disabled: true });
  const done = button('完成', () => modal.close());
  const modal = workbench.openModal({
    title: '默认位置设置', narrow: true,
    body: element('div', { className: 'form-stack' }, field('当前项目默认地址', directory), error),
    actions: [done, choose],
    onEscape(close) { if (!done.disabled) close(); },
  });
  void workbench.request('preferences.getSettings').then(result => {
    if (!modal.panel.isConnected) return;
    if (result.ok) directory.value = result.value.defaultProjectDir;
    else error.textContent = result.message;
    choose.disabled = false;
  });
  async function pick() {
    choose.disabled = done.disabled = true;
    error.textContent = '';
    const result = await workbench.request('preferences.pickProjectDir');
    if (result.ok && result.value) {
      directory.value = result.value.defaultProjectDir;
      onChanged(directory.value);
    } else if (!result.ok) {
      error.textContent = result.message;
    }
    choose.disabled = done.disabled = false;
    choose.focus();
  }
  return modal;
}

function createProject(workbench) {
  const name = input('项目名称', { maxlength: 120, placeholder: '例如　诸暨市图书馆', autofocus: true });
  const directory = input('保存目录', { id: 'new-project-directory', readonly: true });
  const error = element('p', { className: 'form-error', role: 'status' });
  const create = button('创建项目', submit, { className: 'primary', disabled: true });
  const change = button('修改位置…', () => openHubSettings(workbench, setDirectory), { disabled: true });
  const cancel = button('取消', () => modal.close());
  const form = element('form', { className: 'form-stack', onsubmit: event => {
    event.preventDefault();
    if (!create.disabled) void submit();
  } }, field('项目名称', name), field('保存目录', directory), element('div', { className: 'form-row' }, change), error);
  const modal = workbench.openModal({
    title: '新建本地项目', body: form, narrow: true, actions: [cancel, create],
    onEscape(close) { if (!cancel.disabled) close(); },
  });
  void workbench.request('preferences.getSettings').then(result => {
    if (!modal.panel.isConnected) return;
    if (result.ok) setDirectory(result.value.defaultProjectDir);
    else error.textContent = result.message;
    change.disabled = false;
  });

  function setDirectory(value) {
    directory.value = value;
    create.disabled = !value;
    error.textContent = '';
  }

  async function submit() {
    if (create.disabled) return;
    const projectName = name.value.trim();
    if (!projectName) {
      error.textContent = '请输入项目名称。';
      name.focus();
      return;
    }
    create.disabled = cancel.disabled = change.disabled = name.disabled = true;
    error.textContent = '';
    const result = await workbench.request('project.create', { name: projectName });
    if (!result.ok) error.textContent = result.message;
    else {
      modal.close();
      if (result.value?.sessionId) await workbench.useProject(result.value);
    }
    create.disabled = cancel.disabled = change.disabled = name.disabled = false;
  }
}

async function chooseProject(workbench, status, recentId) {
  status.hidden = true;
  const result = recentId
    ? await workbench.request('project.openRecent', { recentId })
    : await chooseFileAndOpen(workbench);
  if (!result) return;
  if (result.ok) {
    if (result.value?.sessionId) await workbench.useProject(result.value);
    return;
  }
  if (recentId && ['NOT_FOUND', 'FILE_DENIED', 'IO_ERROR'].includes(result.code)) {
    const content = element('p', {}, '无法打开最近项目。请重新选择项目文件。');
    const relocate = button('重新定位…', async () => {
      modal.close();
      await chooseProject(workbench, status);
    }, { className: 'primary' });
    const modal = workbench.openModal({ title: '重新定位项目', body: content,
      actions: [button('取消', () => modal.close()), relocate], narrow: true });
    return;
  }
  status.textContent = result.message;
  status.hidden = false;
}

async function chooseFileAndOpen(workbench) {
  const picked = await workbench.request('files.pick', { purpose: 'project-open' });
  if (!picked.ok) return picked;
  if (!picked.value) return null;
  return workbench.request('project.open', { token: picked.value.token });
}

function deleteRecent(workbench, project, refresh) {
  const physical = element('input', { type: 'checkbox', 'data-delete-project-file': true, onchange: update });
  const error = element('p', { className: 'form-error', role: 'status' });
  const cancel = button('取消', () => modal.close());
  const confirm = button('仅从最近列表移除', submit, { className: 'primary recent-remove-confirm' });
  const modal = workbench.openModal({
    title: '删除最近项目', narrow: true,
    body: element('div', { className: 'form-stack' },
      element('p', {}, `从最近项目列表移除「${project.name}」？`),
      element('label', { className: 'form-row' }, physical, '同时删除本地项目文件（不可恢复）'),
      error),
    actions: [cancel, confirm],
    onEscape(close) { if (!confirm.disabled) close(); },
  });
  function update() {
    confirm.textContent = physical.checked ? '删除记录及本地文件' : '仅从最近列表移除';
    confirm.classList.toggle('danger', physical.checked);
  }
  async function submit() {
    if (confirm.disabled) return;
    physical.disabled = cancel.disabled = confirm.disabled = true;
    error.textContent = '';
    const result = await workbench.request('project.removeRecent', {
      recentId: project.recentId, deleteFile: physical.checked,
    });
    if (result.ok) {
      modal.close();
      await refresh();
      if (!document.activeElement?.closest('#hub')) byId('new-project').focus();
    } else {
      error.textContent = result.message;
      physical.disabled = cancel.disabled = confirm.disabled = false;
    }
  }
}

function recentRow(workbench, project, status, refresh) {
  const { recentId, name, fileName, location, openedAt } = project;
  async function reveal() {
    const result = await workbench.request('project.revealRecent', { recentId });
    status.hidden = result.ok;
    status.textContent = result.ok ? '' : result.message;
  }
  return element('div', { className: 'recent-row', 'data-recent-id': recentId },
    element('div', { className: 'recent-details' }, element('strong', {}, name), element('small', {}, fileName),
      button(location, reveal, { className: 'recent-location-link', 'data-recent-location': true,
        title: '打开项目所在文件夹' }),
      element('small', { 'data-recent-opened-at': true }, '最近打开：' + openedTime(openedAt))),
    element('div', { className: 'recent-actions' },
      button('打开', () => chooseProject(workbench, status, recentId)),
      button('删除', () => deleteRecent(workbench, project, refresh))));
}

export function mountProjectHub(workbench) {
  const root = byId('hub');
  const rows = element('div', { className: 'recent-projects' });
  const status = element('p', { role: 'status', className: 'form-error', hidden: true });
  const create = () => createProject(workbench);
  const open = () => chooseProject(workbench, status);

  async function refresh() {
    const result = await workbench.request('project.recent');
    if (!result.ok) {
      status.hidden = false;
      status.textContent = result.message;
      return;
    }
    status.hidden = true;
    rows.replaceChildren(...(result.value.length ? result.value.map(project => recentRow(workbench, project, status, refresh))
      : [element('small', {}, '暂无最近项目')]));
  }

  root.replaceChildren(element('div', { className: 'hub-frame' }, mapWatermark(),
    element('div', { className: 'hub-controls' }, element('h1', {}, '地图标注工作台'),
      element('div', { className: 'hub-actions' },
        button('新建项目', create, { className: 'primary', id: 'new-project' }),
        button('打开项目', open, { id: 'open-project' }), settingsButton(workbench)),
      status, element('h2', {}, '最近项目'), rows)));
  workbench.registerCommand('project.create', create);
  workbench.registerCommand('project.open', open);
  return { refresh };
}
