// Standalone loopback integration demo server for workbench-3d.
// Uses Node built-in modules ONLY (zero npm dependencies, zero model copying).
// Default port: 3488 (strictly avoids 3456, 3468, 18456, 18457).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const WORKBENCH_3D_DIR = path.resolve(__dirname, '..');
const DEMO_DIR = __dirname;
const VIEWER_PUBLIC_DIR = path.join(REPO_ROOT, 'viewer-prototype', 'public');
const THREE_DIR = path.join(REPO_ROOT, 'viewer-prototype', 'node_modules', 'three');
const EXPORTS_ROOT = path.join(REPO_ROOT, 'viewer-prototype', 'exports');
const MAIN_WORKBENCH_DIR = path.join(REPO_ROOT, 'Hackflows-workbench');

const { parseTestPointsCsv, decodeTextBuffer, parseDelimitedText } = require(
  path.join(REPO_ROOT, 'viewer-prototype', 'board-query', 'parsers.js'),
);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.obj': 'text/plain; charset=utf-8',
  '.mtl': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.pdf': 'application/pdf',
};

function safeJoin(baseDir, relPath) {
  const decoded = decodeURIComponent(relPath);
  const full = path.resolve(baseDir, decoded.replace(/^\/+/, ''));
  const rel = path.relative(baseDir, full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return full;
}

function sendFile(res, filePath) {
  if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(filePath).pipe(res);
}

function sendJson(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
  });
  res.end(JSON.stringify(obj));
}

export function readBundle(id, root = EXPORTS_ROOT) {
  const cleanId = String(id || '').replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '');
  const dir = path.join(root, cleanId);
  const manifestPath = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return null;

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const pcbs = (manifest.pcbs || []).map((pcb) => {
    let bom = [];
    let pnp = [];
    let infoText = '';
    let netsData = null;

    if (pcb.bomCsv?.name) {
      const p = path.join(dir, path.basename(pcb.bomCsv.name));
      if (fs.existsSync(p)) bom = parseDelimitedText(decodeTextBuffer(fs.readFileSync(p)));
    }
    if (pcb.pnpCsv?.name) {
      const p = path.join(dir, path.basename(pcb.pnpCsv.name));
      if (fs.existsSync(p)) pnp = parseDelimitedText(decodeTextBuffer(fs.readFileSync(p)));
    }
    if (pcb.pcbInfo?.name) {
      const p = path.join(dir, path.basename(pcb.pcbInfo.name));
      if (fs.existsSync(p)) infoText = fs.readFileSync(p, 'utf8');
    }
    const netsName = pcb.netsJson?.name || fs.readdirSync(dir).find((f) => f.endsWith('_nets.json'));
    if (netsName) {
      const p = path.join(dir, path.basename(netsName));
      if (fs.existsSync(p)) {
        try { netsData = JSON.parse(fs.readFileSync(p, 'utf8')); } catch {}
      }
    }
    return { ...pcb, bom, pnp, infoText, netsData };
  });

  let testPoints = [];
  const projectName = String(manifest.project?.name || cleanId).trim();
  const tpCsvPath = path.join(REPO_ROOT, '项目资料/调试验收/测点.csv');
  if (projectName.toLowerCase() === 'hackflows' && fs.existsSync(tpCsvPath)) {
    try {
      const parsed = parseTestPointsCsv(tpCsvPath, REPO_ROOT);
      testPoints = (parsed.items || []).map((r) => ({
        version: r.version || '',
        designator: r.designator || '',
        net: r.net || '',
        x: r.x,
        y: r.y,
        side: r.side || 'Top',
        condition: r.condition || '',
        expected: r.expected || '',
      }));
    } catch {}
  }

  return {
    id: cleanId,
    baseUrl: `/exports/${encodeURIComponent(cleanId)}`,
    manifest,
    pcbs,
    testPoints,
  };
}

export function createDemoServer() {
  return http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = reqUrl.pathname;

    // 1. Read-only APIs matching viewer-prototype contract
    if (pathname === '/api/projects') {
      const exported = [];
      if (fs.existsSync(EXPORTS_ROOT)) {
        for (const entry of fs.readdirSync(EXPORTS_ROOT, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const mPath = path.join(EXPORTS_ROOT, entry.name, 'manifest.json');
          if (!fs.existsSync(mPath)) continue;
          try {
            const m = JSON.parse(fs.readFileSync(mPath, 'utf8'));
            exported.push({
              id: entry.name,
              projectName: m.project?.name || entry.name,
              exportedAt: m.exportedAt,
              fileCount: m.files?.length || 0,
            });
          } catch {}
        }
      }
      return sendJson(res, 200, { sourceProjects: [], exported });
    }

    const bundleMatch = pathname.match(/^\/api\/exports\/([^/]+)\/bundle$/);
    if (bundleMatch) {
      const bundle = readBundle(decodeURIComponent(bundleMatch[1]));
      if (!bundle) return sendJson(res, 404, { error: 'Export bundle not found' });
      return sendJson(res, 200, bundle);
    }

    // 2. Demo & Integration module routes
    if (pathname === '/demo' || pathname === '/demo/') {
      return sendFile(res, path.join(DEMO_DIR, 'index.html'));
    }
    if (pathname.startsWith('/demo/')) {
      return sendFile(res, safeJoin(DEMO_DIR, pathname.slice('/demo/'.length)));
    }
    if (pathname.startsWith('/workbench-3d/')) {
      return sendFile(res, safeJoin(WORKBENCH_3D_DIR, pathname.slice('/workbench-3d/'.length)));
    }
    if (pathname === '/mock-host.mjs') {
      return sendFile(res, path.join(MAIN_WORKBENCH_DIR, 'mock-host.mjs'));
    }
    if (pathname === '/board.json') {
      return sendFile(res, path.join(REPO_ROOT, 'team-kit', 'board.json'));
    }

    // 3. Reused viewer-prototype static files (same-origin, zero copying)
    if (pathname.startsWith('/vendor/three/')) {
      return sendFile(res, safeJoin(THREE_DIR, pathname.slice('/vendor/three/'.length)));
    }
    if (pathname.startsWith('/exports/')) {
      return sendFile(res, safeJoin(EXPORTS_ROOT, pathname.slice('/exports/'.length)));
    }

    // Root serves viewer-prototype/public/index.html so `/?embed=1` works identically to viewer-prototype!
    if (pathname === '/' || pathname === '/index.html') {
      return sendFile(res, path.join(VIEWER_PUBLIC_DIR, 'index.html'));
    }
    const viewerFile = safeJoin(VIEWER_PUBLIC_DIR, pathname);
    if (viewerFile && fs.existsSync(viewerFile) && fs.statSync(viewerFile).isFile()) {
      return sendFile(res, viewerFile);
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 3488);
  const blockedPorts = new Set([3456, 3468, 18456, 18457]);
  if (blockedPorts.has(port)) {
    console.error(`拒绝占用保留端口 ${port}，请改用其他空闲回环端口（默认 3488）。`);
    process.exit(1);
  }
  const { createMergedServer } = await import('../merged-server.mjs');
  const server = createMergedServer({createDemoServer,readBundle});
  server.listen(port, '127.0.0.1', () => {
    console.log(`workbench-3d 独立联调示例已启动：`);
    console.log(`  真实工作台: http://127.0.0.1:${port}/live/\n  模拟联调页: http://127.0.0.1:${port}/demo/`);
    console.log(`  独立 3D 查看器: http://127.0.0.1:${port}/`);
  });
}

