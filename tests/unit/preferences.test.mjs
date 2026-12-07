import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createPreferences } from '../../src/main/preferences.js';

test('旧项目偏好补齐四角和辅助图层开关，独立保存各项目的开关', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'map-marker-preferences-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'workspace-preferences.json');
  const project = join(folder, '二楼.mapproject');
  const otherProject = join(folder, '三楼.mapproject');
  const layout = { leftCollapsed: true, rightWidth: 402 };
  await writeFile(file, JSON.stringify({ recent: [], layouts: { [project]: layout }, views: {} }));

  const prefs = await createPreferences(file);
  assert.deepEqual(prefs.get(project).layout, {
    ...layout, showCornerNumbers: true, showCornerCoordinates: false, showAuxiliaries: true,
  });
  const updated = { ...layout, showCornerNumbers: false, showCornerCoordinates: true, showAuxiliaries: false };
  await prefs.setLayout(project, updated);
  assert.throws(() => prefs.setLayout(project, { ...updated, showCornerNumbers: 0 }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => prefs.setLayout(project, { ...updated, showCornerCoordinates: null }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => prefs.setLayout(project, { ...updated, showAuxiliaries: 'false' }), { code: 'INVALID_ARGUMENT' });

  const reopened = await createPreferences(file);
  assert.deepEqual(reopened.get(project, 'other-map', 'other-version').layout, updated);
  assert.deepEqual(reopened.get(otherProject).layout, {
    leftCollapsed: false, rightWidth: 322, showCornerNumbers: true, showCornerCoordinates: false, showAuxiliaries: true,
  });
});

test('默认目录、点位折叠和最近时间持久化，删除记录保留其他偏好', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'map-marker-project-default-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'workspace-preferences.json');
  const project = join(directory, '原项目.mapproject');
  const legacy = { recentId: 'old', name: '原项目', fileName: '原项目.mapproject', path: project };
  await writeFile(file, JSON.stringify({ recent: [legacy], layouts: {}, views: {} }));
  const defaultProjectDir = join(directory, '地图标注项目');
  const config = { defaultProjectDir };
  const prefs = await createPreferences(file, config);
  assert.deepEqual(prefs.getSettings(), { defaultProjectDir, cornerPointsCollapsed: false });
  const recent = { recentId: 'old', name: '原项目', fileName: legacy.fileName, location: directory };
  assert.deepEqual(prefs.listRecent(), [{ ...recent, openedAt: null }]);
  await assert.rejects(async () => prefs.setDefaultProjectDir('../外部'), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(async () => prefs.setUiPreferences({ cornerPointsCollapsed: 1 }), { code: 'INVALID_ARGUMENT' });
  const selected = join(directory, '新项目目录');
  await prefs.setDefaultProjectDir(selected);
  await prefs.setUiPreferences({ cornerPointsCollapsed: true });
  const openedAt = '2026-12-06T12:05:00.000Z';
  await prefs.remember({ path: project, name: legacy.name, fileName: legacy.fileName, openedAt });
  const reopened = await createPreferences(file, config);
  assert.deepEqual(reopened.getSettings(), { defaultProjectDir: selected, cornerPointsCollapsed: true });
  assert.deepEqual(reopened.get(project).ui, { cornerPointsCollapsed: true });
  assert.deepEqual(reopened.listRecent(), [{ ...recent, openedAt }]);
  await reopened.removeRecent('old');
  assert.deepEqual((await createPreferences(file, config)).listRecent(), []);
});

test('另存为复制布局及各楼层视图，并替换目标旧偏好', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'map-marker-copy-preferences-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'preferences.json');
  const source = join(directory, '含,分隔符.mapproject');
  const target = join(directory, '另存副本.mapproject');
  const third = join(directory, '含,分隔符.mapproject.其他');
  const prefs = await createPreferences(file);
  const layout = await prefs.setLayout(source, { leftCollapsed: true, rightWidth: 400 });
  const first = await prefs.setView(source, '楼层1', '版本1', { flipX: true, scale: 2 });
  const second = await prefs.setView(source, '楼层2', '版本2', { flipY: false, rotation: 90, scale: 0.5 });
  await prefs.setView(target, '楼层1', '旧版本', { scale: 4 });
  await prefs.setView(third, '楼层3', '版本3', { scale: 3 });
  await prefs.copyProjectPreferences(source, target);
  const reopened = await createPreferences(file);
  assert.deepEqual(reopened.get(target).layout, layout);
  assert.deepEqual(reopened.get(target, '楼层1', '版本1').view, first);
  assert.deepEqual(reopened.get(target, '楼层2', '版本2').view, second);
  assert.deepEqual(reopened.get(target, '楼层1', '旧版本').view, reopened.get(target).view);
  assert.deepEqual(reopened.get(target, '楼层3', '版本3').view, reopened.get(target).view);
  assert.equal(reopened.get(third, '楼层3', '版本3').view.scale, 3);
  assert.deepEqual(reopened.get(source, '楼层2', '版本2').view, second);
});
