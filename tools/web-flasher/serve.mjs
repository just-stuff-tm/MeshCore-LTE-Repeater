#!/usr/bin/env node
// Tiny static server for the flasher preview. No dependencies.
// Usage: node tools/web-flasher/serve.mjs [root] [port]
// Sends Cache-Control: no-cache. Does not implement Range.

import http from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Same policy as flasher/_headers. The node preview is not Cloudflare, so the
// headers are repeated here and the headless check can see a real CSP.
// CORS is omitted: the page is same-origin, and the repeaters are not browsers.
const SECURITY = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'serial=(self), usb=(self), camera=(), microphone=(), geolocation=()',
  'Cache-Control': 'no-cache',
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.zip': 'application/zip',
  '.bin': 'application/octet-stream',
  '.uf2': 'application/octet-stream',
  '.manifest': 'text/plain; charset=utf-8',
};

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(process.argv[2] || path.join(here, '../../flasher'));
const port = Number(process.argv[3] || process.env.PORT || 8788);
const host = '127.0.0.1';

function resolveFile(urlPath) {
  let rel = decodeURIComponent(urlPath.split('?')[0]);
  if (rel.endsWith('/')) rel += 'index.html';
  rel = rel.replace(/^\/+/, '');
  if (!rel) rel = 'index.html';
  const abs = path.resolve(root, rel);
  const rootResolved = path.resolve(root);
  if (abs !== rootResolved && !abs.startsWith(rootResolved + path.sep)) return null;
  return abs;
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { ...SECURITY, Allow: 'GET, HEAD' });
    res.end('Method not allowed');
    return;
  }
  const abs = resolveFile(req.url || '/');
  if (!abs) {
    res.writeHead(400, { ...SECURITY, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad path');
    return;
  }
  let st;
  try {
    st = statSync(abs);
  } catch {
    res.writeHead(404, { ...SECURITY, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  if (st.isDirectory()) {
    res.writeHead(404, { ...SECURITY, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const type = MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, {
    ...SECURITY,
    'Content-Type': type,
    'Content-Length': st.size,
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  createReadStream(abs).pipe(res);
});

server.listen(port, host, () => {
  console.log(`serving ${root} at http://${host}:${port}/`);
});
