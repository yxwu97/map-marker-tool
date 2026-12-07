import { AppError, ERROR_CODES } from '../../shared/contracts/index.js';
import { fingerprintMap, gridToWorld, mapMetrics, parseMap, readGrid } from '../../shared/map/index.js';
import { buildShelfNodeCsv } from '../../shared/exports/index.js';
import { prepareLegacyMigration } from '../../legacy/legacyMigrator.js';
import {
  classifyLocalShelfFits, describeSnapshotNodes, detectShelfCandidates, planRegionMutation,
  hitQuad, runLocalFit, shelfAsGeometry, snapshotGeometry,
} from '../../shared/annotations/index.js';

function detectorInput(grid, parse) {
  return { ...mapMetrics(parse), grid };
}

export async function computeTask(kind, input, progress = () => {}) {
  switch (kind) {
    case 'legacy.migrate':
      progress('migration', 0.2);
      return prepareLegacyMigration(input);
    case 'import': {
      progress('parse', 0.1);
      const parse = parseMap(input.bytes, { deltaBytes: input.deltaBytes });
      const asset = await fingerprintMap(input.bytes);
      progress('recognition', 0.35);
      const floor = detectorInput(readGrid(input.bytes, parse), parse);
      const { base, automatic } = detectShelfCandidates(floor);
      const shelves = [...base, ...automatic];
      const proposed = planRegionMutation({ regions: [], shelves, map: floor, action: { type: 'auto' } });
      return { parse, asset, shelves, regions: proposed.ok ? proposed.regions : [] };
    }
    case 'recognition': {
      const { grid, parse, snapshot, boxCorners, regionBoundary, referenceBoundary } = input;
      const methodId = input.methodId ?? (boxCorners ? 'contour' : 'auto');
      const map = mapMetrics(parse);
      progress('recognition', 0.1);
      const fullBox = [[-.5, map.height - .5], [map.width - .5, map.height - .5],
        [map.width - .5, -.5], [-.5, -.5]];
      const box = boxCorners ?? regionBoundary ?? fullBox;
      let candidates;
      let clipped = 0;
      if (boxCorners || (regionBoundary && methodId !== 'auto')) {
        const fitted = runLocalFit({ grid, map, boxCorners, regionBoundary, referenceBoundary, methodId });
        if (fitted.error) throw new AppError(ERROR_CODES.INVALID_ARGUMENT, fitted.error);
        ({ candidates, clipped } = fitted);
      } else {
        const { base, automatic } = detectShelfCandidates(detectorInput(grid, parse));
        candidates = [...base, ...automatic];
        if (regionBoundary) candidates = candidates.filter(item => item.corners.every(point => hitQuad(point, regionBoundary)));
      }
      progress('comparison', 0.85);
      const { shelves } = snapshotGeometry(snapshot);
      const removed = snapshot.shelves.filter(shelf => shelf.lifecycle === 'deleted').map(shelf => shelfAsGeometry(shelf));
      const merged = snapshot.shelves.filter(shelf => shelf.lifecycle === 'merged').map(shelf => shelfAsGeometry(shelf));
      return { candidates, clipped, rows: classifyLocalShelfFits({ candidates, box, shelves, removed, merged, map }) };
    }
    case 'csv': {
      const { snapshot, parse, exportDate, offsetM } = input;
      progress('numbering', 0.2);
      const described = describeSnapshotNodes(snapshot, mapMetrics(parse));
      if (!described.ok) throw new AppError(ERROR_CODES.INVALID_ARGUMENT, described.error);
      const shelves = described.shelves.map(shelf => ({
        ...shelf,
        nodes: shelf.nodes.map(node => ({ ...node, worldXY: gridToWorld(node.gridXY, parse) })),
      }));
      progress('serialization', 0.75);
      const result = buildShelfNodeCsv({ shelves, exportDate, offsetM });
      return { ...result, shelves };
    }
    default:
      throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '未知后台计算任务。');
  }
}
