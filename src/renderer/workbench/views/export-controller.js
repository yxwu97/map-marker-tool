import { encodeMapPng, encodeRegionPng } from '../../canvas/index.js';

const formats = {
  'node-csv': { purpose: 'export-csv', extension: 'csv', suffix: '节点' },
  'region-json': { purpose: 'export-region-json', extension: 'json' },
  'region-png': { purpose: 'export-region-png', extension: 'png' },
  'map-png': { purpose: 'export-map-png', extension: 'png', suffix: '整图' },
};

export function exportSelection(workbench, options = {}) {
  const current = workbench.context();
  return {
    scope: workbench.scope(), map: current.map, version: current.version, view: current.view,
    region: current.snapshot?.regions.find(region => region.id === (options.regionId ?? current.selectedRegionId)),
    ...options,
  };
}

function defaultFilename(format, { map, version, region }) {
  const source = (version.asset?.fileName ?? version.sourceFilename ?? map?.name ?? '地图')
    .replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').slice(0, 120);
  const revision = version.status === 'draft' ? '-修订' + version.revision : '';
  return `${source}-${version.versionLabel}${revision}-${format.suffix ?? region.displayCode}.${format.extension}`;
}

export async function saveExport(workbench, kind, selection) {
  const format = formats[kind];
  const { scope, version, view, previewId, region } = selection;
  if (!format || !version || !scope?.versionId) return { ok: false, message: '请选择需要导出的地图版本。' };
  if (kind.startsWith('region-') && !region) return { ok: false, message: '请选择需要导出的区域。' };

  const picked = await workbench.request('files.pick', {
    purpose: format.purpose, defaultName: defaultFilename(format, selection),
  });
  if (!picked.ok) return picked;
  if (!picked.value) return { ok: false, cancelled: true };

  const { token, name } = picked.value;
  let result;
  try {
    const input = {
      ...scope, kind, token,
      ...(region ? { regionId: region.id } : {}),
      ...(previewId ? { previewId } : {}),
      ...(version.status === 'draft' ? { expectedRevision: version.revision } : {}),
    };
    if (format.extension !== 'png') {
      result = await workbench.request('export.save', input);
    } else {
      const prepared = await workbench.request('export.prepare', { ...input, view });
      if (!prepared.ok) result = prepared;
      else {
        const { parse, grid, snapshot, asset, jobId, revision } = prepared.value;
        const payload = kind === 'region-png'
          ? await encodeRegionPng({ parse, grid, region: snapshot.regions.find(item => item.id === region.id) })
          : await encodeMapPng({ parse, grid, snapshot, view, assetSha256: asset.sha256 });
        result = await workbench.request('export.savePng', { ...scope, kind, jobId, revision, bytes: payload.bytes });
      }
    }
  } catch (error) {
    result = { ok: false, code: error.code, message: error.message || '生成成果时发生错误。' };
  } finally {
    void workbench.request('files.release', { token });
  }
  return result.ok ? result : { ...result, message: name + ' · ' + result.message };
}

export function announceExport(workbench, result) {
  if (!result.ok || result.cancelled) return;
  const { outputId, path, byteLength } = result.value;
  workbench.notify(`已保存 ${path} · ${byteLength.toLocaleString()} B`, {
    label: '显示文件位置',
    action: () => workbench.request('files.reveal', { outputId }),
  });
}

export function installExportController(workbench) {
  async function run(kind, selection) {
    const result = await saveExport(workbench, kind, selection);
    if (result.cancelled) return;
    if (!result.ok) {
      const stale = ['REVISION_CONFLICT', 'PREVIEW_STALE'].includes(result.code);
      workbench.notify(result.message, { error: true, label: stale ? '重新发起导出' : '重试',
        action: async () => {
          if (!stale) return run(kind, selection);
          const latest = await workbench.refreshVersion();
          if (latest?.ok) return run(kind, exportSelection(workbench));
          workbench.notify(latest?.message ?? '请选择需要导出的地图。', { error: true });
        } });
      return;
    }
    announceExport(workbench, result);
  }

  const commands = {
    'export.csv': 'node-csv', 'export.mapPng': 'map-png', 'region.json': 'region-json', 'region.png': 'region-png',
  };
  for (const [id, kind] of Object.entries(commands)) {
    workbench.registerCommand(id, ({ regionId }) => run(kind, exportSelection(workbench, { regionId })));
  }
}
