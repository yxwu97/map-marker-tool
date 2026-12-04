import { button, element } from '../core/dom.js';

function chooseBackupState(workbench) {
  return new Promise(resolve => {
    let choice;
    const pick = value => { choice = value; dialog.close(); };
    const dialog = workbench.openModal({
      title: '处理未确认编辑',
      body: element('p', {}, '可先处理当前编辑，也可保留编辑并备份最近一次已保存的项目状态。'),
      narrow: true,
      actions: [
        button('返回', () => pick(null)),
        button('仅备份已保存状态', () => pick('saved')),
        button('处理当前编辑', () => pick('handle'), { className: 'primary' }),
      ],
      onClose: () => resolve(choice),
    });
  });
}

export function installBackupDialog(workbench) {
  workbench.registerCommand('project.backup', () => openBackupDialog(workbench));
}

export async function openBackupDialog(workbench) {
  const initial = workbench.context();
  if (!initial.sessionId) return;
  if (initial.editor || initial.saveState === 'saveFailed') {
    const state = await chooseBackupState(workbench);
    if (!state || state === 'handle' && !await workbench.guardLeave()) return;
  } else if (!await workbench.guardLeave()) return;
  if (workbench.scope().sessionId !== initial.sessionId) return;
  const picked = await workbench.request('files.pick', {
    purpose: 'project-backup',
    defaultName: initial.project.name + '-' + new Date().toLocaleDateString('sv-SE') + '.mapproject',
  });
  if (!picked.ok) { workbench.notify(picked.message, { error: true }); return; }
  if (!picked.value) return;
  const token = picked.value.token;
  if (workbench.scope().sessionId !== initial.sessionId) {
    void workbench.request('files.release', { token });
    return;
  }
  const status = element('p', { role: 'status' }, '正在制作一致备份并重新打开校验…');
  const body = element('div', { className: 'form-stack' }, element('strong', {}, picked.value.name), status);
  let busy = true;
  let output;
  const requestClose = close => { if (!busy) close(); };
  const end = button('完成', () => requestClose(dialog.close), { className: 'primary', disabled: true });
  const retry = button('重试', () => save(), { hidden: true });
  const reveal = button('显示文件位置', async () => {
    const shown = await workbench.request('files.reveal', { outputId: output.outputId });
    if (!shown.ok) status.textContent = shown.message;
  }, { hidden: true });
  const dialog = workbench.openModal({
    title: '备份与换机恢复', body, actions: [retry, reveal, end], className: 'project-backup-dialog',
    onEscape: requestClose,
    onClose() { void workbench.request('files.release', { token }); },
  });
  dialog.panel.style.cssText = 'width:min(640px,100%);height:min(450px,100%);transform:translateY(-20px)';
  await save();

  async function save() {
    busy = true;
    retry.hidden = true;
    end.disabled = true;
    status.className = '';
    status.style.color = '';
    status.textContent = '正在制作一致备份并重新打开校验…';
    try {
      const result = await workbench.request('project.backup', { sessionId: initial.sessionId, token });
      if (!result.ok) {
        status.textContent = result.message;
        status.className = 'form-error';
        retry.hidden = result.retryable !== true;
        return;
      }
      output = result.value;
      dialog.panel.querySelector('h2').textContent = '备份已保存';
      dialog.panel.setAttribute('aria-label', '备份已保存');
      status.textContent = '数据库完整性与外键校验通过';
      status.style.color = 'var(--mint)';
      body.append(
        element('p', {}, '完整性校验　' + output.integrityCheck + '　·　外键违规　' + output.foreignKeyCheck.length),
        element('p', { className: 'muted' }, `包含 ${output.summary.maps.length} 张地图、${output.summary.versions.length} 个版本及冻结导出文件。`),
        element('strong', {}, '换机继续编辑'),
        element('p', {}, '将备份拷到另一台电脑，在项目中心选择「打开项目文件」。'),
      );
      reveal.hidden = false;
    } finally {
      busy = false;
      end.disabled = false;
    }
  }
}
