import { AppError, ERROR_CODES } from '../../shared/contracts/index.js';
import { polygonError } from '../../shared/annotations/geometry.js';
import { cropBounds } from '../../shared/exports/index.js';
import { drawMap } from './draw.js';
import {
  canvasContext, colorPalette, createRasterCache, offscreenCanvas, validateRaster, writeColor,
} from './raster.js';
import { DEFAULT_MAP_VIEW, orientedMapSize } from './view.js';

export const PNG_EXPORT_LIMITS = Object.freeze({
  maxSide: 16_384,
  maxPixels: 32 * 1024 * 1024,
});

export function validatePngDimensions({ width, height }) {
  const { maxSide, maxPixels } = PNG_EXPORT_LIMITS;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      width > maxSide || height > maxSide || width > Math.floor(maxPixels / height)) {
    throw new AppError('PNG_TOO_LARGE', 'PNG 超出画布尺寸或内存限制，请导出范围更小的区域裁图。');
  }
}

async function encodePng(size, compose) {
  validatePngDimensions(size);
  try {
    const canvas = offscreenCanvas(size.width, size.height);
    compose(canvas);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    if (blob.type !== 'image/png' || blob.size <= 8) throw new Error('Empty PNG');
    return { ...size, bytes: new Uint8Array(await blob.arrayBuffer()) };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('PNG_ENCODE_FAILED', '无法生成 PNG，请检查可用内存或缩小区域范围后重试。');
  }
}

function regionMask(points) {
  const edges = points.map(([x, y], index) => {
    const [nextX, nextY] = points[(index + 1) % points.length];
    return [x, y, nextX - x, nextY - y];
  });
  return (x, y) => {
    let positive = false;
    let negative = false;
    for (const [startX, startY, dx, dy] of edges) {
      const cross = dx * (y - startY) - dy * (x - startX);
      positive ||= cross > 1e-8;
      negative ||= cross < -1e-8;
      if (positive && negative) return false;
    }
    return true;
  };
}

export async function encodeRegionPng({ parse, grid, region }) {
  validateRaster(parse, grid);
  if (!region?.boundaryGrid) {
    throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '请选择一个已保存的区域再导出裁图。');
  }
  const { boundaryGrid } = region;
  const reason = polygonError(boundaryGrid, parse);
  if (reason) throw new AppError(ERROR_CODES.INVALID_ARGUMENT, reason);
  const bounds = cropBounds(boundaryGrid, parse.width, parse.height);
  const { x0, yMax, width, height } = bounds;
  const contains = regionMask(boundaryGrid);
  const palette = colorPalette('engineering');
  const png = await encodePng({ width, height }, canvas => {
    const context = canvasContext(canvas);
    const image = context.createImageData(width, height);
    for (let v = 0; v < height; v++) {
      const y = yMax - v;
      const row = y * parse.width;
      for (let u = 0; u < width; u++) {
        const x = x0 + u;
        // The legacy cutout keeps a cell when its centre or any corner is in the area.
        if (contains(x, y) || contains(x - 0.5, y - 0.5) || contains(x - 0.5, y + 0.5) ||
            contains(x + 0.5, y - 0.5) || contains(x + 0.5, y + 0.5)) {
          writeColor(image.data, (v * width + u) * 4, palette, grid[row + x]);
        }
      }
    }
    context.putImageData(image, 0, 0);
  });
  return { ...png, bounds };
}

/** Capture the named version at one pixel per grid cell, without transient workbench state. */
export async function encodeMapPng({ parse, grid, snapshot, view = {}, assetSha256, cache }) {
  validateRaster(parse, grid);
  const {
    colorScheme = DEFAULT_MAP_VIEW.colorScheme, flipX = DEFAULT_MAP_VIEW.flipX,
    flipY = DEFAULT_MAP_VIEW.flipY, rotation = DEFAULT_MAP_VIEW.rotation,
  } = view;
  const viewport = orientedMapSize(parse, rotation);
  const exportView = { colorScheme, flipX, flipY, rotation, scale: 1 };
  return encodePng(viewport, canvas => drawMap(canvas, {
    parse, grid, snapshot, view: exportView, assetSha256, viewport, dpr: 1,
    cache: cache ?? createRasterCache({ maxBytes: 0 }),
  }));
}
