const express = require('express');
const fs = require('fs');
const path = require('path');
const dgram = require('dgram');
const net = require('net');
const { exportProjectWithCli, postProcessExports, renderGerberForPcb } = require('./cli-exporter');
const { parseTestPointsCsv } = require('./board-query/parsers');

const app = express();
const PORT = Number(process.env.PORT || 3456);
const EXPORTS_ROOT = path.resolve(__dirname, 'exports');
const WORKSPACE_ROOT = path.resolve(__dirname, '..');

fs.mkdirSync(EXPORTS_ROOT, { recursive: true });

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/vendor/three', express.static(path.join(__dirname, 'node_modules', 'three')));
app.use('/exports', express.static(EXPORTS_ROOT));

app.get('/api/cam/route', (req, res) => {
  const host = String(req.query.host || '');
  const octets = host.split('.').map(Number);
  const privateAddress = net.isIP(host) === 4 && octets.length === 4 && (
    octets[0] === 10 ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
    (octets[0] === 192 && octets[1] === 168) ||
    (octets[0] === 169 && octets[1] === 254)
  );
  if (!privateAddress) return res.status(400).json({ error: 'CAM host must be a private IPv4 address' });

  const socket = dgram.createSocket('udp4');
  const fail = () => {
    try { socket.close(); } catch {}
    if (!res.headersSent) res.status(502).json({ error: 'Cannot select a route to the CAM device' });
  };
  const timer = setTimeout(fail, 3000);
  socket.once('error', () => {
    clearTimeout(timer);
    fail();
  });
  socket.connect(8001, host, () => {
    clearTimeout(timer);
    const address = socket.address().address;
    socket.close();
    res.set('Cache-Control', 'no-store');
    res.json({ address });
  });
});

function isLoopbackRequest(req) {
  const address = req.socket.remoteAddress || '';
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function getCamIoConfig() {
  const host = String(process.env.PINEACAM_IO_HOST || '');
  const token = String(process.env.PINEACAM_IO_TOKEN || '');
  const octets = host.split('.').map(Number);
  const privateAddress = net.isIP(host) === 4 && octets.length === 4 && (
    octets[0] === 10 ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
    (octets[0] === 192 && octets[1] === 168) ||
    (octets[0] === 169 && octets[1] === 254)
  );
  if (!privateAddress || token.length < 32) return null;
  return { host, token };
}

async function proxyCamIo(req, res, method, endpoint, body) {
  if (!isLoopbackRequest(req)) return res.status(403).json({ error: 'CAM IO API is available to local clients only' });
  const config = getCamIoConfig();
  if (!config) return res.status(503).json({ error: 'Configure PINEACAM_IO_HOST and a 32-character PINEACAM_IO_TOKEN' });

  try {
    const response = await fetch(`http://${config.host}:8002${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${config.token}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    const payload = await response.json();
    res.set('Cache-Control', 'no-store');
    res.status(response.status).json(payload);
  } catch (err) {
    res.status(502).json({ error: `CAM IO service unavailable: ${err.message}` });
  }
}

app.get('/api/cam-io/health', (req, res) => proxyCamIo(req, res, 'GET', '/api/v1/health'));
app.get('/api/cam-io/capabilities', (req, res) => proxyCamIo(req, res, 'GET', '/api/v1/capabilities'));
app.post('/api/cam-io/gpio/A6', (req, res) => {
  const level = req.body?.level;
  if (typeof level !== 'number' || !Number.isInteger(level) || (level !== 0 && level !== 1)) {
    return res.status(400).json({ error: 'level must be integer 0 or 1' });
  }
  return proxyCamIo(req, res, 'POST', '/api/v1/gpio/A6', { level });
});

function camIoResourceName(value) {
  const name = String(value || '');
  return /^[A-Za-z0-9_.-]+$/.test(name) ? name : null;
}

app.get('/api/cam-io/uart/:port/read', (req, res) => {
  const port = camIoResourceName(req.params.port);
  if (!port) return res.status(400).json({ error: 'invalid UART profile name' });
  const maxBytes = req.query.max_bytes === undefined ? undefined : Number(req.query.max_bytes);
  const timeoutMs = req.query.timeout_ms === undefined ? undefined : Number(req.query.timeout_ms);
  if ((maxBytes !== undefined && (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 4096)) ||
      (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 1000))) {
    return res.status(400).json({ error: 'invalid UART read limits' });
  }
  const query = new URLSearchParams();
  if (maxBytes !== undefined) query.set('max_bytes', String(maxBytes));
  if (timeoutMs !== undefined) query.set('timeout_ms', String(timeoutMs));
  const suffix = query.toString() ? `?${query}` : '';
  return proxyCamIo(req, res, 'GET', `/api/v1/uart/${encodeURIComponent(port)}/read${suffix}`);
});

app.post('/api/cam-io/uart/:port/write', (req, res) => {
  const port = camIoResourceName(req.params.port);
  if (!port) return res.status(400).json({ error: 'invalid UART profile name' });
  const body = req.body;
  const validPayload = body && typeof body === 'object' &&
    ((typeof body.hex === 'string' && body.hex.length <= 8192) ||
      (typeof body.base64 === 'string' && body.base64.length <= 8192));
  if (!validPayload) return res.status(400).json({ error: 'provide hex or base64 payload' });
  return proxyCamIo(req, res, 'POST', `/api/v1/uart/${encodeURIComponent(port)}/write`, body);
});

app.post('/api/cam-io/spi/:device/transfer', (req, res) => {
  const device = camIoResourceName(req.params.device);
  if (!device) return res.status(400).json({ error: 'invalid SPI profile name' });
  const body = req.body;
  const validPayload = body && typeof body === 'object' &&
    ((typeof body.hex === 'string' && body.hex.length <= 8192) ||
      (typeof body.base64 === 'string' && body.base64.length <= 8192));
  if (!validPayload) return res.status(400).json({ error: 'provide hex or base64 payload' });
  if (body.mode !== undefined && (!Number.isInteger(body.mode) || body.mode < 0 || body.mode > 3)) {
    return res.status(400).json({ error: 'SPI mode must be 0, 1, 2, or 3' });
  }
  if (body.speed_hz !== undefined && (!Number.isInteger(body.speed_hz) || body.speed_hz < 1 || body.speed_hz > 100000000)) {
    return res.status(400).json({ error: 'invalid SPI speed_hz' });
  }
  return proxyCamIo(req, res, 'POST', `/api/v1/spi/${encodeURIComponent(device)}/transfer`, body);
});

app.post('/api/cam-io/pwm/:pin', (req, res) => {
  const pin = camIoResourceName(req.params.pin);
  if (!pin) return res.status(400).json({ error: 'invalid PWM profile name' });
  return proxyCamIo(req, res, 'POST', `/api/v1/pwm/${encodeURIComponent(pin)}`, req.body);
});

function decodeCsvText(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.slice(2).toString('utf16le');
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.allocUnsafe(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    return swapped.toString('utf16le');
  }
  return buf.toString('utf8');
}

function parseDelimitedTable(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];
  const sep = lines[0].includes('\t') ? '\t' : ',';
  const parseLine = (line) => {
    const cells = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === sep && !inQuotes) {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells;
  };
  const headers = parseLine(lines[0]);
  return lines.slice(1).map((line) => {
    const values = parseLine(line);
    const row = {};
    headers.forEach((h, idx) => {
      row[h] = values[idx] ?? '';
    });
    return row;
  });
}

app.get('/api/projects', (req, res) => {
  const sourceProjects = [];
  try {
    for (const entry of fs.readdirSync(WORKSPACE_ROOT, { withFileTypes: true })) {
      const lower = entry.name.toLowerCase();
      if (lower.endsWith('.epro2') || lower.endsWith('.epro') || lower.endsWith('.eprj2') || lower.endsWith('.eprj3')) {
        sourceProjects.push({
          name: entry.name,
          path: path.join(WORKSPACE_ROOT, entry.name).replace(/\\/g, '/'),
        });
      }
    }
  } catch {}

  const exported = [];
  try {
    for (const entry of fs.readdirSync(EXPORTS_ROOT, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const manifestPath = path.join(EXPORTS_ROOT, entry.name, 'manifest.json');
        if (fs.existsSync(manifestPath)) {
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
    }
  } catch {}

  res.json({ sourceProjects, exported });
});

app.get('/api/exports/:id/bundle', async (req, res) => {
  const id = req.params.id.replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '');
  const dir = path.join(EXPORTS_ROOT, id);
  const manifestPath = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return res.status(404).json({ error: 'Export bundle not found' });
  }

  let manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  let manifestDirty = false;

  // Ensure legacy .obj zip (saved without .zip ext) is also extracted if needed
  for (const pcb of manifest.pcbs || []) {
    if (pcb.model3dObj && !pcb.model3dExtracted) {
      const rawPath = path.join(dir, pcb.model3dObj.name);
      if (fs.existsSync(rawPath)) {
        const head = fs.readFileSync(rawPath).slice(0, 2);
        if (head[0] === 0x50 && head[1] === 0x4b) {
          const AdmZip = require('adm-zip');
          const subDirName = `${path.parse(pcb.model3dObj.name).name}_extracted`;
          const targetDir = path.join(dir, subDirName);
          fs.mkdirSync(targetDir, { recursive: true });
          new AdmZip(rawPath).extractAllTo(targetDir, true);
          const entries = fs.readdirSync(targetDir);
          const objFile = entries.find((f) => f.toLowerCase().endsWith('.obj'));
          const mtlFile = entries.find((f) => f.toLowerCase().endsWith('.mtl'));
          pcb.model3dExtracted = {
            dir: subDirName,
            obj: objFile ? `${subDirName}/${objFile}` : null,
            mtl: mtlFile ? `${subDirName}/${mtlFile}` : null,
          };
          manifestDirty = true;
        }
      }
    }
    if (pcb.gerber && !pcb.gerberRender) {
      try {
        const meta = await renderGerberForPcb(dir, pcb);
        if (meta) manifestDirty = true;
      } catch (e) {
        console.warn('Gerber render warning:', e.message);
      }
    }
  }

  if (manifestDirty) {
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  }

  const parsedPcbs = (manifest.pcbs || []).map((pcb) => {
    let bom = [];
    let pnp = [];
    let infoText = '';
    let netsData = null;

    if (pcb.bomCsv) {
      const p = path.join(dir, pcb.bomCsv.name);
      if (fs.existsSync(p)) {
        bom = parseDelimitedTable(decodeCsvText(fs.readFileSync(p)));
      }
    }
    if (pcb.pnpCsv) {
      const p = path.join(dir, pcb.pnpCsv.name);
      if (fs.existsSync(p)) {
        pnp = parseDelimitedTable(decodeCsvText(fs.readFileSync(p)));
      }
    }
    if (pcb.pcbInfo) {
      const p = path.join(dir, pcb.pcbInfo.name);
      if (fs.existsSync(p)) {
        infoText = fs.readFileSync(p, 'utf8');
      }
    }
    const netsFileName = pcb.netsJson?.name
      || fs.readdirSync(dir).find((f) => f.endsWith('_nets.json'));
    if (netsFileName) {
      const p = path.join(dir, netsFileName);
      if (fs.existsSync(p)) {
        try {
          netsData = JSON.parse(fs.readFileSync(p, 'utf8'));
        } catch {}
      }
    }
    return { ...pcb, bom, pnp, infoText, netsData };
  });

  // Load verified test points only when current project matches reference board (hackflows)
  let verifiedTestPoints = [];
  const projectName = String(manifest.project?.name || id || '').trim();
  const tpCsvPath = path.join(WORKSPACE_ROOT, '项目资料/调试验收/测点.csv');
  if (projectName.toLowerCase() === 'hackflows' && fs.existsSync(tpCsvPath)) {
    try {
      const parsedTp = parseTestPointsCsv(tpCsvPath, WORKSPACE_ROOT);
      verifiedTestPoints = (parsedTp.items || []).map((r) => ({
        version: r.version || '',
        designator: r.designator || '',
        net: r.net || '',
        x: r.x,
        y: r.y,
        side: r.side || 'Top',
        condition: r.condition || '',
        expected: r.expected || '',
      }));
    } catch (e) {
      console.warn('Test points CSV warning:', e.message);
    }
  }

  res.json({
    id,
    baseUrl: `/exports/${encodeURIComponent(id)}`,
    manifest,
    pcbs: parsedPcbs,
    testPoints: verifiedTestPoints,
  });
});

// Active CLI export jobs
const jobs = new Map();

app.post('/api/export', (req, res) => {
  const { projectPath, includeStep = false, includeIbom = false, headless = true } = req.body || {};
  if (!projectPath) {
    return res.status(400).json({ error: 'projectPath is required' });
  }
  const absProject = path.resolve(projectPath);
  if (!fs.existsSync(absProject)) {
    return res.status(404).json({ error: `Project file not found: ${absProject}` });
  }

  const exportId = path.basename(absProject, path.extname(absProject)).replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '_');
  const outDir = path.join(EXPORTS_ROOT, exportId);
  const jobId = `job_${Date.now()}`;

  const job = {
    id: jobId,
    exportId,
    status: 'running',
    logs: [],
    error: null,
    manifest: null,
    clients: new Set(),
  };
  jobs.set(jobId, job);

  const pushEvent = (type, payload) => {
    const msg = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of job.clients) {
      client.write(msg);
    }
  };

  const onLog = (text) => {
    const entry = { time: new Date().toISOString(), text };
    job.logs.push(entry);
    pushEvent('log', entry);
  };

  exportProjectWithCli({
    projectPath: absProject,
    outDir,
    headless: Boolean(headless),
    includeStep: Boolean(includeStep),
    includeIbom: Boolean(includeIbom),
    onLog,
  }).then((manifest) => {
    job.status = 'done';
    job.manifest = manifest;
    pushEvent('done', { exportId, manifest });
  }).catch((err) => {
    job.status = 'error';
    job.error = err.message;
    onLog(`导出失败: ${err.message}`);
    pushEvent('fail', { error: err.message });
  });

  res.json({ jobId, exportId });
});

app.get('/api/export/:jobId/events', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  for (const entry of job.logs) {
    res.write(`event: log\ndata: ${JSON.stringify(entry)}\n\n`);
  }
  if (job.status === 'done') {
    res.write(`event: done\ndata: ${JSON.stringify({ exportId: job.exportId, manifest: job.manifest })}\n\n`);
    return res.end();
  }
  if (job.status === 'error') {
    res.write(`event: fail\ndata: ${JSON.stringify({ error: job.error })}\n\n`);
    return res.end();
  }

  job.clients.add(res);
  req.on('close', () => {
    job.clients.delete(res);
  });
});

function onListening() {
  console.log(`JLCEDA CLI Viewer Prototype running at http://localhost:${PORT}`);
}
if (process.env.HACKFLOWS_LOCAL_ONLY === '1') {
  app.listen(PORT, '127.0.0.1', onListening);
} else {
  app.listen(PORT, () => {
    onListening();
  });
}
