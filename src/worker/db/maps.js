import { AppError, ERROR_CODES } from '../../shared/contracts/index.js';
import { checkIntegrity } from './backup.js';
import { PUBLISHED_VERSION_TRIGGERS } from './schema.js';

export function deleteMapCascade(db, mapId) {
  if (!db.isTransaction) throw new Error('删除地图须在项目写事务内执行。');
  const map = db.prepare('UPDATE maps SET current_published_id = NULL WHERE id = ?').run(mapId);
  if (!map.changes) throw new AppError(ERROR_CODES.NOT_FOUND, '未找到指定地图。');
  const assets = db.prepare('SELECT DISTINCT asset_id FROM map_versions WHERE map_id = ?').all(mapId);
  // SQLite rolls back these schema changes with the map rows if any step fails.
  db.exec(`
    DROP TRIGGER IF EXISTS published_version_no_update;
    DROP TRIGGER IF EXISTS published_version_no_delete;
  `);
  db.prepare('UPDATE map_versions SET parent_version_id = NULL WHERE map_id = ? AND parent_version_id IS NOT NULL')
    .run(mapId);
  // draft_operations rows are removed by the version foreign key's ON DELETE CASCADE.
  db.prepare('DELETE FROM map_versions WHERE map_id = ?').run(mapId);
  db.prepare('DELETE FROM legacy_imports WHERE map_id = ?').run(mapId);
  db.prepare('DELETE FROM maps WHERE id = ?').run(mapId);
  const deleteOrphanAsset = db.prepare(`DELETE FROM map_assets WHERE id = ?
    AND NOT EXISTS (SELECT 1 FROM map_versions WHERE asset_id = map_assets.id)`);
  for (const { asset_id: assetId } of assets) deleteOrphanAsset.run(assetId);
  db.exec(PUBLISHED_VERSION_TRIGGERS);
  checkIntegrity(db);
}
