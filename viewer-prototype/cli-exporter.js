const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const pcbStackup = require('pcb-stackup');

const DEFAULT_CLI_PATH = process.env.LCEDA_PRO_CLI || 'D:/lceda-pro/lceda-pro.exe';

function toForwardSlash(p) {
  return String(p).replace(/\\/g, '/');
}

function runCli(cliPath, args, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const child = spawn(cliPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error(`CLI timeout after ${timeoutMs}ms: ${args.join(' ')}`));
    }, timeoutMs);

    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const trimmed = stdout.trim();
      let parsed = null;
      if (trimmed) {
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          const lastBrace = trimmed.lastIndexOf('{');
          if (lastBrace >= 0) {
            try { parsed = JSON.parse(trimmed.slice(lastBrace)); } catch {}
          }
        }
      }
      if (!parsed) {
        return reject(new Error(`CLI exited (${code}) with non-JSON output: ${trimmed || stderr}`));
      }
      if (!parsed.ok) {
        return reject(new Error(parsed.error?.message || JSON.stringify(parsed.error) || 'CLI error'));
      }
      resolve(parsed);
    });
  });
}

async function renderGerberForPcb(outDir, pcb, onLog) {
  if (!pcb.gerber) return null;
  const zipPath = path.join(outDir, pcb.gerber.name);
  if (!fs.existsSync(zipPath)) return null;

  const zip = new AdmZip(zipPath);
  const gerberExts = /\.(gtl|gbl|gto|gbo|gts|gbs|gtp|gbp|gko|drl)$/i;
  const layers = zip.getEntries()
    .filter((e) => !e.isDirectory && gerberExts.test(e.entryName))
    .map((e) => ({ filename: path.basename(e.entryName), gerber: e.getData().toString('utf8') }));

  if (layers.length === 0) return null;

  const renderDirName = `pcb_${pcb.index + 1}_gerber_svg`;
  const renderDir = path.join(outDir, renderDirName);
  fs.mkdirSync(renderDir, { recursive: true });

  const stackup = await pcbStackup(layers, {
    color: {
      fr4: '#153b22',
      cu: '#cfa844',
      cf: '#e6c25a',
      sm: 'rgba(10, 102, 46, 0.86)',
      ss: '#f8fafc',
      sp: '#94a3b8',
      out: '#fbbf24',
    },
  });

  fs.writeFileSync(path.join(renderDir, 'top.svg'), stackup.top.svg, 'utf8');
  fs.writeFileSync(path.join(renderDir, 'bottom.svg'), stackup.bottom.svg, 'utf8');

  const meta = {
    dir: renderDirName,
    topSvg: `${renderDirName}/top.svg`,
    bottomSvg: `${renderDirName}/bottom.svg`,
    topViewBox: stackup.top.viewBox,
    bottomViewBox: stackup.bottom.viewBox,
    width: stackup.top.width,
    height: stackup.top.height,
    units: stackup.top.units,
  };
  pcb.gerberRender = meta;
  onLog?.(`已生成真实 Gerber 仿真视图 (top.svg / bottom.svg, ${stackup.top.width}×${stackup.top.height} ${stackup.top.units})`);
  return meta;
}

/**
 * Extract zip artifacts (like 3D OBJ+MTL zip or multi-page SVG zip) so browser can load them directly.
 */
async function postProcessExports(outDir, manifest, onLog) {
  for (const pcb of manifest.pcbs || []) {
    if (pcb.model3dObj && pcb.model3dObj.name.endsWith('.zip')) {
      const zipPath = path.join(outDir, pcb.model3dObj.name);
      if (fs.existsSync(zipPath)) {
        const subDirName = path.basename(pcb.model3dObj.name, '.zip');
        const targetDir = path.join(outDir, subDirName);
        fs.mkdirSync(targetDir, { recursive: true });
        const zip = new AdmZip(zipPath);
        zip.extractAllTo(targetDir, true);
        const entries = fs.readdirSync(targetDir);
        const objFile = entries.find((f) => f.toLowerCase().endsWith('.obj'));
        const mtlFile = entries.find((f) => f.toLowerCase().endsWith('.mtl'));
        pcb.model3dExtracted = {
          dir: subDirName,
          obj: objFile ? `${subDirName}/${objFile}` : null,
          mtl: mtlFile ? `${subDirName}/${mtlFile}` : null,
        };
        onLog?.(`已解压 3D 模型: ${entries.join(', ')}`);
      }
    }
    try {
      await renderGerberForPcb(outDir, pcb, onLog);
    } catch (e) {
      onLog?.(`Gerber SVG 渲染警告: ${e.message}`);
    }
  }

  for (const sch of manifest.schematics || []) {
    if (sch.svg && sch.svg.name.endsWith('.zip')) {
      const zipPath = path.join(outDir, sch.svg.name);
      if (fs.existsSync(zipPath)) {
        const subDirName = path.basename(sch.svg.name, '.zip');
        const targetDir = path.join(outDir, subDirName);
        fs.mkdirSync(targetDir, { recursive: true });
        const zip = new AdmZip(zipPath);
        zip.extractAllTo(targetDir, true);
        const entries = fs.readdirSync(targetDir).filter((f) => f.toLowerCase().endsWith('.svg'));
        if (entries.length > 0) {
          sch.svgExtracted = entries.map((f) => `${subDirName}/${f}`);
        }
      }
    }
  }

  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}

async function exportProjectWithCli({
  projectPath,
  outDir,
  cliPath = DEFAULT_CLI_PATH,
  headless = true,
  includeStep = false,
  includeIbom = false,
  onLog = () => {},
}) {
  const absProject = path.resolve(projectPath);
  if (!fs.existsSync(absProject)) {
    throw new Error(`工程文件不存在: ${absProject}`);
  }
  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut, { recursive: true });

  const ext = path.extname(absProject).toLowerCase();
  const isArchive = ext === '.epro2' || ext === '.epro';
  let sessionId = null;

  try {
    onLog(`[1/4] 正在启动嘉立创 EDA Pro CLI (${cliPath})...`);
    const openArgs = ['open', '--headless', String(headless)];
    if (!isArchive) {
      openArgs.push('--path', toForwardSlash(absProject));
    }
    const openRes = await runCli(cliPath, openArgs, 60000);
    sessionId = openRes.value.sessionId;
    onLog(`[1/4] 会话已建立: ${sessionId}`);

    let projectUuid = null;
    if (isArchive) {
      onLog(`[2/4] 检测到 ${ext} 归档工程，正在导入到本地工作区...`);
      const cacheDir = path.resolve(__dirname, '.cache', `import_${Date.now()}`);
      fs.mkdirSync(cacheDir, { recursive: true });
      const b64 = fs.readFileSync(absProject).toString('base64');
      const importScript = `
const b64 = ${JSON.stringify(b64)};
const bin = atob(b64);
const bytes = new Uint8Array(bin.length);
for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
const f = new File([bytes], ${JSON.stringify(path.basename(absProject))}, { type: 'application/zip' });
const res = await eda.sys_FileManager.importProjectByProjectFile(f, 'JLCEDA Pro', undefined, {
  operation: 'Offline Client Local Path',
  folderPath: ${JSON.stringify(toForwardSlash(cacheDir))},
  fileFormat: 'eprj3'
});
return res;
`;
      const importScriptPath = path.join(cacheDir, 'import.js');
      fs.writeFileSync(importScriptPath, importScript, 'utf8');
      const importRes = await runCli(cliPath, [
        'invoke',
        '--session', sessionId,
        '--code-file', toForwardSlash(importScriptPath),
        '--timeout', '60000',
      ], 70000);
      projectUuid = importRes.value?.uuid;
      onLog(`[2/4] 工程导入完成: ${importRes.value?.friendlyName || projectUuid}`);
    } else {
      onLog(`[2/4] 已直接打开工程: ${path.basename(absProject)}`);
    }

    onLog('[3/4] 正在自动导出原理图、PCB 与 3D 模型...');
    const exportScriptPath = path.resolve(__dirname, 'eda-scripts', 'export-all.js');
    const invokeArgs = JSON.stringify({
      outDir: toForwardSlash(absOut),
      projectUuid,
      includeStep,
      includeIbom,
    });
    const exportRes = await runCli(cliPath, [
      'invoke',
      '--session', sessionId,
      '--code-file', toForwardSlash(exportScriptPath),
      '--args', invokeArgs,
      '--timeout', '240000',
    ], 250000);

    const manifest = await postProcessExports(absOut, exportRes.value, onLog);
    onLog(`[4/4] 导出完成！共生成 ${manifest.files.length} 个文件。`);
    return manifest;
  } finally {
    if (sessionId) {
      try {
        await runCli(cliPath, ['session', 'close', '--session', sessionId, '--destroy', 'true'], 15000);
        onLog(`会话已安全关闭: ${sessionId}`);
      } catch (e) {
        onLog(`关闭会话警告: ${e.message}`);
      }
    }
  }
}

module.exports = { exportProjectWithCli, DEFAULT_CLI_PATH, postProcessExports, renderGerberForPcb };

if (require.main === module) {
  const projectPath = process.argv[2] || path.resolve(__dirname, '..', 'hackflows.epro2');
  const outDir = process.argv[3] || path.resolve(__dirname, 'exports', path.basename(projectPath, path.extname(projectPath)));
  exportProjectWithCli({
    projectPath,
    outDir,
    onLog: (msg) => console.log(msg),
  }).then((m) => {
    console.log('Done:', m.project.name, 'files:', m.files.length);
  }).catch((err) => {
    console.error('Export failed:', err);
    process.exit(1);
  });
}
