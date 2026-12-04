import { AppError, ERROR_CODES } from '../../shared/contracts/index.js';

export const COLOR_SCHEMES = Object.freeze(['engineering', 'standard', 'inverted', 'raw']);
const TILE_PIXELS = 1024;
const DEFAULT_CACHE_BYTES = 96 * 1024 * 1024;
const palettes = new Map();

export function colorPalette(scheme) {
  if (!COLOR_SCHEMES.includes(scheme)) {
    throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '所选底图配色无效。');
  }
  if (palettes.has(scheme)) return palettes.get(scheme);

  const data = new Uint8ClampedArray(256 * 4);
  for (let value = -128; value < 128; value++) {
    const pixel = (value + 128) * 4;
    let rgb;
    if (scheme === 'engineering') {
      const gray = value < 0
        ? Math.round(215 + 40 * Math.min(1, -value / 60))
        : Math.round(40 * (1 - Math.min(1, value / 60)));
      rgb = value === 0 ? [45, 55, 72] : [gray, gray, gray];
    } else if (scheme === 'standard' || scheme === 'inverted') {
      const gray = 127 + (scheme === 'inverted' ? value : -value);
      rgb = [gray, gray, gray];
    } else if (value === 0) {
      rgb = [30, 41, 59];
    } else if (value < 0) {
      const t = -value / 128;
      rgb = [Math.round(56 + 164 * t), Math.round(189 + 56 * t), 255];
    } else {
      const t = 1 - value / 127;
      rgb = [255, Math.round(160 * t), Math.round(60 * t)];
    }
    data.set(rgb, pixel);
    data[pixel + 3] = 255;
  }
  palettes.set(scheme, data);
  return data;
}

export function writeColor(target, offset, palette, signedValue) {
  const index = (signedValue + 128) * 4;
  target[offset] = palette[index];
  target[offset + 1] = palette[index + 1];
  target[offset + 2] = palette[index + 2];
  target[offset + 3] = 255;
}

export function validateRaster(parse, grid) {
  const { width, height } = parse;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 ||
      !(grid instanceof Int8Array) || grid.length !== width * height) {
    throw new AppError(ERROR_CODES.INVALID_MAP, '底图栅格与当前的地图尺寸不匹配，请重新读取当前版本。');
  }
}

export function canvasContext(canvas) {
  const context = canvas.getContext('2d');
  if (!context) {
    throw new AppError('CANVAS_UNAVAILABLE', '无法创建绘图画布，请检查可用内存后重试。');
  }
  return context;
}

export function offscreenCanvas(width, height) {
  if (typeof OffscreenCanvas !== 'function') {
    throw new AppError('CANVAS_UNAVAILABLE', '当前窗口缺少离屏画布支持。');
  }
  return new OffscreenCanvas(width, height);
}

function newRasterTile(parse, grid, palette, x0, y0, step) {
  const width = Math.min(TILE_PIXELS, Math.ceil((parse.width - x0) / step));
  const height = Math.min(TILE_PIXELS, Math.ceil((parse.height - y0) / step));
  const tile = offscreenCanvas(width, height);
  const context = canvasContext(tile);
  const image = context.createImageData(width, height);
  const half = Math.floor(step / 2);
  for (let y = 0; y < height; y++) {
    const row = Math.min(parse.height - 1, y0 + y * step + half) * parse.width;
    for (let x = 0; x < width; x++) {
      const index = row + Math.min(parse.width - 1, x0 + x * step + half);
      writeColor(image.data, (y * width + x) * 4, palette, grid[index]);
    }
  }
  context.putImageData(image, 0, 0);
  return tile;
}

/** Cache raster tiles in raw grid orientation. Identity without a SHA belongs to the raster buffer. */
export function createRasterCache({ maxBytes = DEFAULT_CACHE_BYTES } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '栅格缓存容量无效。');
  }
  const entries = new Map();
  const identities = new WeakMap();
  let nextIdentity = 0;
  let allocated = 0;

  function draw(context, { parse, grid, assetSha256, colorScheme, transform, viewport, scale, dpr }) {
    validateRaster(parse, grid);
    if (!identities.has(grid)) identities.set(grid, ++nextIdentity);
    let step = 1;
    const maxSide = Math.max(parse.width, parse.height);
    while (step < maxSide && step * scale * dpr <= 0.5) step *= 2;

    const { width, height } = viewport;
    const corners = [[0, 0], [width, 0], [0, height], [width, height]].map(transform.screenToGrid);
    const xs = corners.map(point => point[0]);
    const ys = corners.map(point => point[1]);
    const xMin = Math.max(0, Math.floor(Math.min(...xs) + 0.5));
    const yMin = Math.max(0, Math.floor(Math.min(...ys) + 0.5));
    const xMax = Math.min(parse.width - 1, Math.ceil(Math.max(...xs) - 0.5));
    const yMax = Math.min(parse.height - 1, Math.ceil(Math.max(...ys) - 0.5));
    if (xMin > xMax || yMin > yMax) return;
    const span = step * TILE_PIXELS;
    const identity = JSON.stringify([assetSha256 ?? identities.get(grid), parse, colorScheme, step]);
    const palette = colorPalette(colorScheme);

    context.save();
    context.beginPath();
    context.rect(-0.5, -0.5, parse.width, parse.height);
    context.clip();
    context.imageSmoothingEnabled = false;
    for (let y = Math.floor(yMin / span) * span; y <= yMax; y += span) {
      for (let x = Math.floor(xMin / span) * span; x <= xMax; x += span) {
        const key = `${identity}/${x}/${y}`;
        let tile = entries.get(key);
        if (tile) {
          entries.delete(key);
          entries.set(key, tile);
        } else {
          tile = newRasterTile(parse, grid, palette, x, y, step);
          const bytes = tile.width * tile.height * 4;
          while (entries.size && allocated + bytes > maxBytes) {
            const [oldest, previous] = entries.entries().next().value;
            allocated -= previous.width * previous.height * 4;
            entries.delete(oldest);
          }
          if (bytes <= maxBytes) {
            entries.set(key, tile);
            allocated += bytes;
          }
        }
        context.drawImage(tile, x - 0.5, y - 0.5, tile.width * step, tile.height * step);
      }
    }
    context.restore();
  }

  return {
    draw,
    clear() {
      entries.clear();
      allocated = 0;
    },
  };
}
