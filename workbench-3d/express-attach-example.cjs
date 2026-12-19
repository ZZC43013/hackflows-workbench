'use strict';

/**
 * Reference Node / Express 4 middleware for mounting the calibrated 3D viewer and optional JLCEDA bridge
 * on the SAME ORIGIN as the main Hackflows Workbench backend.
 *
 * IMPORTANT:
 * 1. `enableRealEdaBridge` defaults to `false` (off). Never enable two bridges on port 18456 at the same time
 *    (do NOT run `hackflows-eda-extension/preview.js` or `auto-preview.cjs` concurrently with `attach.cjs`).
 * 2. Serves existing `viewer-prototype/public` and `viewer-prototype/exports` read-only in place without copying models.
 * 3. Call AFTER `app.use(express.json())` and BEFORE your workbench SPA fallback route.
 */

const fs = require('node:fs');
const path = require('node:path');

/**
 * @param {import('express').Express} app
 * @param {import('express')} express
 * @param {object} options
 * @param {string} options.repoRoot Absolute path to the Hackflows workspace root
 * @param {boolean} [options.enableRealEdaBridge=false] Explicitly opt-in to attach hackflows-eda-extension/attach.cjs (port 18456)
 * @returns {{ close: () => void, edaBridgeServer: import('http').Server | null }}
 */
function attachWorkbench3dRoutes(app, express, options = {}) {
  const repoRoot = path.resolve(options.repoRoot || path.resolve(__dirname, '..'));
  const viewerPublicDir = path.join(repoRoot, 'viewer-prototype', 'public');
  const threeDir = path.join(repoRoot, 'viewer-prototype', 'node_modules', 'three');
  const exportsRoot = path.join(repoRoot, 'viewer-prototype', 'exports');
  const workbench3dDir = path.join(repoRoot, 'workbench-3d');
  const edaExtDir = path.join(repoRoot, 'hackflows-eda-extension');

  // 1. Same-origin static mounts (zero model copying)
  app.use('/workbench-3d', express.static(workbench3dDir));
  app.use('/vendor/three', express.static(threeDir));
  app.use('/exports', express.static(exportsRoot));
  // Viewer static files (index.html, app.js, reference-material.js, selection-pass.js, inspector-ui.js, component-model.js)
  app.use('/viewer-3d', express.static(viewerPublicDir));
  // Expose workbench.mjs only when caller needs browser-side createEdaClient
  app.get('/eda/workbench.mjs', (_req, res) => {
    const file = path.join(edaExtDir, 'workbench.mjs');
    if (!fs.existsSync(file)) return res.status(404).end();
    res.type('application/javascript').sendFile(file);
  });

  // 2. Read-only snapshot bundle metadata endpoints (reuses viewer-prototype/board-query/parsers.js)
  const { parseTestPointsCsv, parseDelimitedText, decodeTextBuffer } = require(path.join(repoRoot, 'viewer-prototype', 'board-query', 'parsers.js'));

  app.get('/api/projects', (_req, res) => {
    const exported = [];
    if (fs.existsSync(exportsRoot)) {
      for (const entry of fs.readdirSync(exportsRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const manifestPath = path.join(exportsRoot, entry.name, 'manifest.json');
        if (!fs.existsSync(manifestPath)) continue;
        try {
          const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
          exported.push({
            id: entry.name,
            projectName: m.project?.name || entry.name,
            exportedAt: m.exportedAt,
            fileCount: m.files?.length || 0,
          });
        } catch {}
      }
    }
    res.json({ sourceProjects: [], exported });
  });

  app.get('/api/exports/:id/bundle', (req, res) => {
    const id = String(req.params.id || '').replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '');
    const dir = path.join(exportsRoot, id);
    const manifestPath = path.join(dir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      return res.status(404).json({ error: 'Export bundle not found' });
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const pcbs = (manifest.pcbs || []).map((pcb) => {
      const netsName = pcb.netsJson?.name || fs.readdirSync(dir).find((f) => f.endsWith('_nets.json'));
      const netsData = netsName && fs.existsSync(path.join(dir, path.basename(netsName)))
        ? JSON.parse(fs.readFileSync(path.join(dir, path.basename(netsName)), 'utf8'))
        : null;
      function table(file) {
        if (!file?.name) return [];
        const csv = path.join(dir, path.basename(file.name));
        return fs.existsSync(csv) ? parseDelimitedText(decodeTextBuffer(fs.readFileSync(csv))) : [];
      }
      return { ...pcb, bom: table(pcb.bomCsv), pnp: table(pcb.pnpCsv), infoText: '', netsData };
    });
    let testPoints = [];
    const tpCsv = path.join(repoRoot, '项目资料/调试验收/测点.csv');
    if (String(manifest.project?.name || id).toLowerCase() === 'hackflows' && fs.existsSync(tpCsv)) {
      try {
        testPoints = parseTestPointsCsv(tpCsv, repoRoot).items || [];
      } catch {}
    }
    return res.json({ id, baseUrl: `/exports/${encodeURIComponent(id)}`, manifest, pcbs, testPoints });
  });

  // 3. Optional real JLCEDA Pro bridge (default OFF; opt-in only)
  let edaBridgeServer = null;
  if (options.enableRealEdaBridge === true) {
    // Only attach when no other bridge (preview.js / auto-preview.cjs) is occupying 127.0.0.1:18456
    const attachBridge = require(path.join(edaExtDir, 'attach.cjs'));
    edaBridgeServer = attachBridge(app, express, exportsRoot);
  }

  return {
    edaBridgeServer,
    close() {
      try {
        edaBridgeServer?.close?.();
      } catch {}
    },
  };
}

module.exports = { attachWorkbench3dRoutes };
