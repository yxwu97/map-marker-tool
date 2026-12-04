import { byId, button, element, field, input } from '../core/dom.js';

export function mountProjectHub(workbench) {
  const root = byId('hub');
  const rows = element('div', { className: 'recent-projects' });
  const status = element('p', { role: 'status', className: 'form-error', hidden: true });
  const open = () => workbench.run('project.open');

  async function chooseProject(recentId) {
    const result = recentId
      ? await workbench.request('project.openRecent', { recentId })
      : await chooseFileAndOpen();
    if (!result) return;
    if (result.ok) {
      if (result.value?.sessionId) await workbench.useProject(result.value);
      return;
    }
    if (recentId && ['NOT_FOUND', 'FILE_DENIED', 'IO_ERROR'].includes(result.code)) {
      const content = element('p', {}, '无法打开最近项目。请重新选择项目文件。');
      const relocate = button('重新定位…', async () => { modal.close(); await chooseProject(); }, { className: 'primary' });
      const modal = workbench.openModal({ title: '重新定位项目', body: content,
        actions: [button('取消', () => modal.close()), relocate], narrow: true });
      return;
    }
    status.textContent = result.message;
    status.hidden = false;
  }

  async function chooseFileAndOpen() {
    const picked = await workbench.request('files.pick', { purpose: 'project-open' });
    if (!picked.ok) return picked;
    if (!picked.value) return null;
    return workbench.request('project.open', { token: picked.value.token });
  }

  function createProject() {
    const name = input('项目名称', { maxlength: 120, placeholder: '例如　诸暨市图书馆' });
    const error = element('p', { className: 'form-error', role: 'status' });
    const form = element('form', { className: 'form-stack' }, field('项目名称', name), error);
    const create = button('选择位置并创建…', submit, { className: 'primary' });
    let modal;
    async function submit() {
      const projectName = name.value.trim();
      if (!projectName) {
        error.textContent = '请输入项目名称。';
        name.focus();
        return;
      }
      create.disabled = true;
      try {
        const defaultName = projectName.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-').slice(0, 110) + '.mapproject';
        const picked = await workbench.request('files.pick', { purpose: 'project-create', defaultName });
        if (!picked.ok) { error.textContent = picked.message; return; }
        if (!picked.value) return;
        const created = await workbench.request('project.create', { token: picked.value.token, name: projectName });
        if (!created.ok) { error.textContent = created.message; return; }
        modal.close();
        if (created.value?.sessionId) await workbench.useProject(created.value);
      } finally {
        create.disabled = false;
      }
    }
    form.addEventListener('submit', event => { event.preventDefault(); if (!create.disabled) void submit(); });
    modal = workbench.openModal({ title: '新建本地项目', body: form, narrow: true,
      actions: [button('取消', () => modal.close()), create] });
  }

  root.replaceChildren(element('div', { className: 'hub-frame' },
    element('div', { className: 'hub-controls' }, element('h1', {}, '地图标注工作台'),
      element('p', {}, '打开或新建项目，在本地导入底图、标注书架与区域。'),
      element('div', { className: 'hub-actions' },
        button('新建项目', createProject, { className: 'primary', id: 'new-project' }),
        button('打开项目文件', open, { id: 'open-project' })),
      status, element('h2', {}, '最近项目'), rows,
      element('div', { className: 'hub-actions' },
        button('迁移旧浏览器标注', () => workbench.run('legacy.open'), { id: 'migrate-project' }),
        button('打开换机备份', open))),
    element('div', { className: 'hub-illustration', 'aria-hidden': 'true' },
      element('div', {}, Array.from({ length: 12 }, () => element('i'))))));
  workbench.registerCommand('project.create', createProject);
  workbench.registerCommand('project.open', () => chooseProject());

  return {
    async refresh() {
      const result = await workbench.request('project.recent');
      if (!result.ok) return;
      rows.replaceChildren(...(result.value.length ? result.value.map(project =>
        element('div', { className: 'recent-row' },
          element('div', {}, element('strong', {}, project.name), element('small', {}, project.fileName)),
          button('打开', () => chooseProject(project.recentId)))) : [element('small', {}, '暂无最近项目')]));
    },
  };
}
