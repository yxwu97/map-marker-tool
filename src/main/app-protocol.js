import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { protocol } from 'electron';

const scheme = 'mapmarker';
export const workbenchUrl = scheme + '://app/renderer/workbench/index.html';
const assets = new Set(['renderer', 'shared']);
const mediaTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};
const csp = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "font-src 'self'", "connect-src 'self'", "worker-src 'self' blob:",
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');

export function registerAppScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
}

export function isWorkbenchUrl(url) {
  return url === workbenchUrl;
}

export function serveAppScheme(sourceRoot) {
  protocol.handle(scheme, async request => {
    try {
      const url = new URL(request.url);
      if (request.method !== 'GET' || url.host !== 'app' || url.username || url.password) return new Response(null, { status: 403 });
      const path = decodeURIComponent(url.pathname);
      const parts = path.slice(1).split('/');
      const type = mediaTypes[extname(path)];
      if (!type || !assets.has(parts[0]) || parts.some(part => !part || part === '.' || part === '..' ||
          part.includes('\\') || part.includes('\0'))) return new Response(null, { status: 404 });
      return new Response(await readFile(join(sourceRoot, ...parts)), {
        headers: { 'Content-Type': type, 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff' },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
  return () => protocol.unhandle(scheme);
}
