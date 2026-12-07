import { isDeepStrictEqual as equal } from 'node:util';
import { AppError, ERROR_CODES, validateSnapshot } from '../../shared/contracts/index.js';

const snapshotMeta = ['schemaVersion', 'detectorVersion', 'candidateBaseline', 'numberingCounters'];
const fields = ['parse', 'calibration'];

export function readDraftState(row) {
  return {
    snapshot: JSON.parse(row.snapshot_json),
    parse: JSON.parse(row.parse_json),
    calibration: JSON.parse(row.calibration_json),
  };
}

function deltaEntities(before, after) {
  const oldItems = new Map(before.map((value, index) => [value.id, { index, value }]));
  const newItems = new Map(after.map((value, index) => [value.id, { index, value }]));
  const notReordered = equal(before.filter(item => newItems.has(item.id)).map(item => item.id),
    after.filter(item => oldItems.has(item.id)).map(item => item.id));
  const changes = [];
  for (const id of new Set([...oldItems.keys(), ...newItems.keys()])) {
    const old = oldItems.get(id) ?? null;
    const next = newItems.get(id) ?? null;
    if (!equal(old?.value, next?.value) || (!notReordered && old?.index !== next?.index)) {
      changes.push({ id, before: old, after: next });
    }
  }
  return changes;
}

export function diffDraft(before, after) {
  const patch = {
    shelves: deltaEntities(before.snapshot.shelves, after.snapshot.shelves),
    regions: deltaEntities(before.snapshot.regions, after.snapshot.regions),
    auxiliaries: deltaEntities(before.snapshot.auxiliaries ?? [], after.snapshot.auxiliaries ?? []),
    metadata: {},
  };
  const hadAuxiliaries = before.snapshot.auxiliaries !== undefined;
  const hasAuxiliaries = after.snapshot.auxiliaries !== undefined;
  if (hadAuxiliaries !== hasAuxiliaries) patch.auxiliaryPresence = { before: hadAuxiliaries, after: hasAuxiliaries };
  for (const key of snapshotMeta) {
    if (!equal(before.snapshot[key], after.snapshot[key])) {
      patch.metadata[key] = { before: before.snapshot[key], after: after.snapshot[key] };
    }
  }
  for (const key of fields) {
    if (!equal(before[key], after[key])) patch[key] = { before: before[key], after: after[key] };
  }
  return patch;
}

export function describeChanges(patch, side = 'after') {
  const auxiliaries = patch.auxiliaries ?? [];
  return {
    shelves: patch.shelves.flatMap(change => change[side] ? [change[side].value] : []),
    regions: patch.regions.flatMap(change => change[side] ? [change[side].value] : []),
    auxiliaries: auxiliaries.flatMap(change => change[side] ? [change[side].value] : []),
    removedShelfIds: patch.shelves.filter(change => !change[side]).map(change => change.id),
    removedRegionIds: patch.regions.filter(change => !change[side]).map(change => change.id),
    removedAuxiliaryIds: auxiliaries.filter(change => !change[side]).map(change => change.id),
    ...(patch.parse ? { parse: patch.parse[side] } : {}),
    ...(patch.calibration ? { calibration: patch.calibration[side] } : {}),
  };
}

function applyEntities(entities, changes, side) {
  const modified = new Set(changes.map(change => change.id));
  const result = entities.filter(entity => !modified.has(entity.id));
  const inserts = changes.flatMap(change => change[side] ? [change[side]] : []);
  for (const entry of inserts.sort((a, b) => a.index - b.index)) {
    result.splice(entry.index, 0, entry.value);
  }
  return result;
}

function applyPatch(state, patch, side) {
  for (const entity of ['shelves', 'regions']) state.snapshot[entity] = applyEntities(state.snapshot[entity], patch[entity], side);
  if (patch.auxiliaryPresence?.[side] === false) delete state.snapshot.auxiliaries;
  else if (patch.auxiliaries?.length || patch.auxiliaryPresence?.[side]) {
    state.snapshot.auxiliaries = applyEntities(state.snapshot.auxiliaries ?? [], patch.auxiliaries ?? [], side);
  }
  for (const [key, change] of Object.entries(patch.metadata)) state.snapshot[key] = change[side];
  for (const key of fields) if (patch[key]) state[key] = patch[key][side];
  return state;
}

function countOperations(db, versionId) {
  return db.prepare('SELECT count(*) AS count FROM draft_operations WHERE version_id = ?').get(versionId).count;
}

function persist(db, row, state, cursor) {
  validateSnapshot(state.snapshot);
  const updated = db.prepare(`
    UPDATE map_versions
    SET snapshot_json = ?, parse_json = ?, calibration_json = ?, revision = revision + 1, operation_cursor = ?, updated_at = ?
    WHERE id = ? AND revision = ? AND status = 'draft'
  `).run(JSON.stringify(state.snapshot), JSON.stringify(state.parse), JSON.stringify(state.calibration),
    cursor, new Date().toISOString(), row.id, row.revision);
  if (updated.changes !== 1) {
    throw new AppError(ERROR_CODES.REVISION_CONFLICT, '草稿已经变动，请刷新后重新编辑。', { retryable: true });
  }
}

function operationResult(row, revision, cursor, operationCount, changes, issues) {
  return { versionId: row.id, revision, operationCursor: cursor, operationCount, changed: changes, issues };
}

export function writeDraftStep(db, row, after, kind, issues = []) {
  const patch = diffDraft(readDraftState(row), after);
  const changed = describeChanges(patch);
  if (!patch.shelves.length && !patch.regions.length && !patch.auxiliaries.length && !patch.auxiliaryPresence &&
      !Object.keys(patch.metadata).length && !patch.parse && !patch.calibration) {
    return operationResult(row, row.revision, row.operation_cursor, countOperations(db, row.id), changed, issues);
  }
  const cursor = row.operation_cursor + 1;
  db.prepare('DELETE FROM draft_operations WHERE version_id = ? AND sequence > ?').run(row.id, row.operation_cursor);
  db.prepare('INSERT INTO draft_operations (version_id, sequence, kind, patch_json, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(row.id, cursor, kind, JSON.stringify(patch), new Date().toISOString());
  persist(db, row, after, cursor);
  return operationResult(row, row.revision + 1, cursor, cursor, changed, issues);
}

export function moveDraftCursor(db, row, action) {
  const undo = action === 'undo';
  const sequence = row.operation_cursor + (undo ? 0 : 1);
  const entry = db.prepare('SELECT patch_json FROM draft_operations WHERE version_id = ? AND sequence = ?')
    .get(row.id, sequence);
  if (!entry) throw new AppError(ERROR_CODES.INVALID_ARGUMENT, undo ? '没有可撤销的编辑。' : '没有可重做的编辑。');
  const patch = JSON.parse(entry.patch_json);
  const side = undo ? 'before' : 'after';
  const cursor = row.operation_cursor + (undo ? -1 : 1);
  persist(db, row, applyPatch(readDraftState(row), patch, side), cursor);
  const operationCount = countOperations(db, row.id);
  return operationResult(row, row.revision + 1, cursor, operationCount, describeChanges(patch, side), []);
}
