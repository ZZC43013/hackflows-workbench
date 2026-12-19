'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { BoardQueryError, ERROR_CODES } = require('./errors');

const LAYER_NAMES = Object.freeze({
  1: 'Top',
  2: 'Bottom',
  12: 'Multi-Layer',
});

function toPosixPath(filePath) {
  return filePath.replace(/\\/g, '/');
}

function toDisplayPath(absPath, baseDir) {
  if (!absPath) return null;
  if (baseDir) {
    const rel = path.relative(baseDir, absPath);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return toPosixPath(rel);
    }
  }
  return toPosixPath(absPath);
}

function decodeTextBuffer(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le');
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.allocUnsafe(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    return swapped.toString('utf16le');
  }
  let text = buf.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }
  return text;
}

function parseDelimitedText(text) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return [];
  const sep = lines[0].includes('\t') ? '\t' : ',';

  const parseLine = (line) => {
    const cells = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === sep && !inQuotes) {
        cells.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    return cells;
  };

  const headers = parseLine(lines[0]);
  return lines.slice(1).map((line, index) => {
    const values = parseLine(line);
    const row = { __line: index + 2 };
    headers.forEach((header, colIndex) => {
      row[header] = values[colIndex] ?? '';
    });
    return row;
  });
}

function readRequiredFile(absPath, role, baseDir) {
  if (!fs.existsSync(absPath)) {
    throw new BoardQueryError(
      ERROR_CODES.MISSING_FILE,
      `缺少必需文件 (${role}): ${toDisplayPath(absPath, baseDir)}`,
      { role, path: toDisplayPath(absPath, baseDir) },
    );
  }
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) {
    throw new BoardQueryError(
      ERROR_CODES.MISSING_FILE,
      `目标路径不是文件 (${role}): ${toDisplayPath(absPath, baseDir)}`,
      { role, path: toDisplayPath(absPath, baseDir) },
    );
  }
  return fs.readFileSync(absPath);
}

function readRequiredJson(absPath, role, baseDir) {
  const buf = readRequiredFile(absPath, role, baseDir);
  const text = decodeTextBuffer(buf);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new BoardQueryError(
      ERROR_CODES.INVALID_JSON,
      `JSON 解析失败 (${role}): ${toDisplayPath(absPath, baseDir)} - ${err.message}`,
      { role, path: toDisplayPath(absPath, baseDir), cause: err.message },
    );
  }
}

function parseFiniteNumber(value, fieldName, sourceLabel) {
  const cleaned = typeof value === 'string' ? value.trim().replace(/mm$/i, '') : value;
  const num = Number(cleaned);
  if (!Number.isFinite(num)) {
    throw new BoardQueryError(
      ERROR_CODES.INVALID_DATA,
      `字段 ${fieldName} 不是有效数字 (${sourceLabel}): ${JSON.stringify(value)}`,
      { field: fieldName, source: sourceLabel, rawValue: value },
    );
  }
  return num;
}

function layerToName(layer) {
  if (layer === null || layer === undefined || layer === '') return 'Unknown';
  const num = Number(layer);
  if (Object.prototype.hasOwnProperty.call(LAYER_NAMES, num)) {
    return LAYER_NAMES[num];
  }
  return `Layer_${layer}`;
}

function layerToSide(layer) {
  const num = Number(layer);
  if (num === 1) return 'Top';
  if (num === 2) return 'Bottom';
  if (num === 12) return 'Multi-Layer';
  return 'Unknown';
}

function parseManifest(manifestAbsPath, baseDir) {
  const raw = readRequiredJson(manifestAbsPath, 'manifest', baseDir);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BoardQueryError(
      ERROR_CODES.INVALID_DATA,
      `manifest.json 顶层必须为对象: ${toDisplayPath(manifestAbsPath, baseDir)}`,
      { path: toDisplayPath(manifestAbsPath, baseDir) },
    );
  }
  if (!raw.project || typeof raw.project.name !== 'string' || !raw.project.name.trim()) {
    throw new BoardQueryError(
      ERROR_CODES.INVALID_DATA,
      `manifest.json 缺少有效的 project.name: ${toDisplayPath(manifestAbsPath, baseDir)}`,
      { path: toDisplayPath(manifestAbsPath, baseDir) },
    );
  }
  if (typeof raw.exportedAt !== 'string' || !raw.exportedAt.trim()) {
    throw new BoardQueryError(
      ERROR_CODES.INVALID_DATA,
      `manifest.json 缺少有效的 exportedAt: ${toDisplayPath(manifestAbsPath, baseDir)}`,
      { path: toDisplayPath(manifestAbsPath, baseDir) },
    );
  }
  return raw;
}

/**
 * Locate the PCB nets JSON file relative to manifest.json's directory.
 * Never trusts host-specific absolute paths stored inside manifest.json.
 */
function resolveNetsFilePath(manifest, manifestAbsPath, pcbIndex, explicitNetsAbsPath, baseDir) {
  const exportDir = path.dirname(manifestAbsPath);
  const pcbs = Array.isArray(manifest.pcbs) ? manifest.pcbs : [];
  const pcb = pcbs[pcbIndex] || null;

  if (explicitNetsAbsPath) {
    return {
      absPath: explicitNetsAbsPath,
      listedInManifest: false,
      resolutionMode: 'explicit_option',
      pcb,
    };
  }

  // 1. Prefer relative file name declared in manifest.pcbs[pcbIndex].netsJson.name
  if (pcb && pcb.netsJson && typeof pcb.netsJson.name === 'string' && pcb.netsJson.name.trim()) {
    const relName = path.basename(pcb.netsJson.name.trim());
    return {
      absPath: path.join(exportDir, relName),
      listedInManifest: true,
      resolutionMode: 'manifest_pcb_netsJson',
      pcb,
    };
  }

  // 2. Check manifest.files for a *_nets.json entry (by basename only)
  const files = Array.isArray(manifest.files) ? manifest.files : [];
  const manifestNetsEntry = files.find(
    (entry) => entry && typeof entry.name === 'string' && entry.name.endsWith('_nets.json'),
  );
  if (manifestNetsEntry) {
    const relName = path.basename(manifestNetsEntry.name.trim());
    return {
      absPath: path.join(exportDir, relName),
      listedInManifest: true,
      resolutionMode: 'manifest_files_entry',
      pcb,
    };
  }

  // 3. Conventional relative filename in the same directory: pcb_<index+1>_<pcbName>_nets.json
  if (pcb && typeof pcb.name === 'string' && pcb.name.trim()) {
    const idxNum = Number.isInteger(pcb.index) ? pcb.index + 1 : pcbIndex + 1;
    const candidateName = `pcb_${idxNum}_${pcb.name.trim()}_nets.json`;
    const candidateAbs = path.join(exportDir, candidateName);
    if (fs.existsSync(candidateAbs)) {
      return {
        absPath: candidateAbs,
        listedInManifest: false,
        resolutionMode: 'sibling_convention',
        pcb,
      };
    }
  }

  // 4. Fallback: find *_nets.json in manifest directory
  if (fs.existsSync(exportDir)) {
    const matches = fs
      .readdirSync(exportDir)
      .filter((name) => name.endsWith('_nets.json'))
      .sort();
    if (matches.length === 1) {
      return {
        absPath: path.join(exportDir, matches[0]),
        listedInManifest: false,
        resolutionMode: 'sibling_glob_single',
        pcb,
      };
    }
    if (matches.length > 1) {
      throw new BoardQueryError(
        ERROR_CODES.INVALID_DATA,
        `导出目录存在多个 *_nets.json 文件，无法自动确定目标文件，请显式指定 netsPath: ${matches.join(', ')}`,
        { directory: toDisplayPath(exportDir, baseDir), candidates: matches },
      );
    }
  }

  const expectedName = pcb && pcb.name
    ? `pcb_${(Number.isInteger(pcb.index) ? pcb.index : pcbIndex) + 1}_${pcb.name}_nets.json`
    : '*_nets.json';
  throw new BoardQueryError(
    ERROR_CODES.MISSING_FILE,
    `在 manifest 同目录未找到网表坐标文件 (${expectedName}): ${toDisplayPath(exportDir, baseDir)}`,
    { role: 'netsJson', directory: toDisplayPath(exportDir, baseDir), expectedName },
  );
}

function parseNetsJson(netsAbsPath, baseDir) {
  const raw = readRequiredJson(netsAbsPath, 'netsJson', baseDir);
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.components)) {
    throw new BoardQueryError(
      ERROR_CODES.INVALID_DATA,
      `网表 JSON 缺少 components 数组: ${toDisplayPath(netsAbsPath, baseDir)}`,
      { path: toDisplayPath(netsAbsPath, baseDir) },
    );
  }
  const units = typeof raw.units === 'string' && raw.units.trim() ? raw.units.trim() : 'mm';
  const sourceLabel = toDisplayPath(netsAbsPath, baseDir);

  const components = raw.components.map((comp, idx) => {
    if (!comp || typeof comp.designator !== 'string' || !comp.designator.trim()) {
      throw new BoardQueryError(
        ERROR_CODES.INVALID_DATA,
        `网表 JSON 第 ${idx} 个器件缺少有效 designator (${sourceLabel})`,
        { index: idx, source: sourceLabel },
      );
    }
    const designator = comp.designator.trim();
    const x = parseFiniteNumber(comp.x, `components[${idx}].x`, sourceLabel);
    const y = parseFiniteNumber(comp.y, `components[${idx}].y`, sourceLabel);
    const rotation = comp.rotation === undefined || comp.rotation === null
      ? 0
      : parseFiniteNumber(comp.rotation, `components[${idx}].rotation`, sourceLabel);
    const pinsRaw = Array.isArray(comp.pins) ? comp.pins : [];
    const pins = pinsRaw.map((pin, pIdx) => {
      if (!pin || pin.padNumber === undefined || pin.padNumber === null || String(pin.padNumber).trim() === '') {
        throw new BoardQueryError(
          ERROR_CODES.INVALID_DATA,
          `器件 ${designator} 第 ${pIdx} 个焊盘缺少有效 padNumber (${sourceLabel})`,
          { designator, pinIndex: pIdx, source: sourceLabel },
        );
      }
      return {
        padNumber: String(pin.padNumber).trim(),
        net: typeof pin.net === 'string' ? pin.net.trim() : '',
        x: parseFiniteNumber(pin.x, `${designator}.pins[${pIdx}].x`, sourceLabel),
        y: parseFiniteNumber(pin.y, `${designator}.pins[${pIdx}].y`, sourceLabel),
        layer: pin.layer ?? comp.layer ?? null,
      };
    });
    const declaredNets = Array.isArray(comp.nets)
      ? comp.nets.map((n) => (typeof n === 'string' ? n.trim() : '')).filter(Boolean)
      : [];

    return {
      index: idx,
      designator,
      rawName: typeof comp.name === 'string' ? comp.name : '',
      x,
      y,
      layer: comp.layer ?? null,
      rotation,
      bbox: comp.bbox && typeof comp.bbox === 'object' ? { ...comp.bbox } : null,
      declaredNets,
      pins,
    };
  });

  return {
    pcbName: typeof raw.pcbName === 'string' && raw.pcbName.trim() ? raw.pcbName.trim() : 'PCB1',
    units,
    declaredComponentCount: Number.isInteger(raw.componentCount) ? raw.componentCount : null,
    trackCount: Number.isInteger(raw.trackCount) ? raw.trackCount : (Array.isArray(raw.tracks) ? raw.tracks.length : null),
    viaCount: Number.isInteger(raw.viaCount) ? raw.viaCount : (Array.isArray(raw.vias) ? raw.vias.length : null),
    components,
  };
}

function parseTestPointsCsv(csvAbsPath, baseDir) {
  const buf = readRequiredFile(csvAbsPath, 'testPointsCsv', baseDir);
  const text = decodeTextBuffer(buf);
  const rows = parseDelimitedText(text);
  const sourceLabel = toDisplayPath(csvAbsPath, baseDir);

  if (rows.length === 0) {
    throw new BoardQueryError(
      ERROR_CODES.INVALID_DATA,
      `测点 CSV 为空: ${sourceLabel}`,
      { source: sourceLabel },
    );
  }

  const byDesignator = new Map();
  const duplicates = [];
  const versions = new Set();

  const items = rows.map((row) => {
    const designator = (row['位号'] || row.designator || '').trim();
    if (!designator) {
      throw new BoardQueryError(
        ERROR_CODES.INVALID_DATA,
        `测点 CSV 第 ${row.__line} 行缺少位号 (${sourceLabel})`,
        { line: row.__line, source: sourceLabel },
      );
    }
    const version = (row['版本'] || row.version || '').trim();
    if (version) versions.add(version);

    const item = {
      line: row.__line,
      version,
      designator,
      net: (row['网络'] || row.net || '').trim(),
      x: parseFiniteNumber(row['X_mm'] ?? row.x_mm, `line ${row.__line}.X_mm`, sourceLabel),
      y: parseFiniteNumber(row['Y_mm'] ?? row.y_mm, `line ${row.__line}.Y_mm`, sourceLabel),
      side: (row['板面'] || row.side || '').trim(),
      condition: (row['条件'] || row.condition || '').trim(),
      expected: (row['预期'] || row.expected || '').trim(),
      units: 'mm',
    };

    if (byDesignator.has(designator)) {
      duplicates.push(designator);
    } else {
      byDesignator.set(designator, item);
    }
    return item;
  });

  return {
    source: sourceLabel,
    versions: Array.from(versions),
    items,
    byDesignator,
    duplicates,
  };
}

function parseBoardJson(boardAbsPath, baseDir) {
  const raw = readRequiredJson(boardAbsPath, 'boardJson', baseDir);
  const sourceLabel = toDisplayPath(boardAbsPath, baseDir);
  if (!raw || typeof raw !== 'object' || !raw.parts || typeof raw.parts !== 'object' || Array.isArray(raw.parts)) {
    throw new BoardQueryError(
      ERROR_CODES.INVALID_DATA,
      `board.json 缺少有效的 parts 对象: ${sourceLabel}`,
      { source: sourceLabel },
    );
  }

  const parts = new Map();
  const testPoints = new Map();

  for (const [designatorKey, info] of Object.entries(raw.parts)) {
    const designator = designatorKey.trim();
    const x = parseFiniteNumber(info.x_mm, `parts.${designator}.x_mm`, sourceLabel);
    const y = parseFiniteNumber(info.y_mm, `parts.${designator}.y_mm`, sourceLabel);
    const entry = {
      designator,
      x,
      y,
      rotationDeg: info.rotation_deg === undefined ? 0 : parseFiniteNumber(info.rotation_deg, `parts.${designator}.rotation_deg`, sourceLabel),
      side: typeof info.side === 'string' ? info.side.trim() : '',
      model: typeof info.model === 'string' ? info.model.trim() : '',
      net: typeof info.net === 'string' ? info.net.trim() : null,
      condition: typeof info.condition === 'string' ? info.condition.trim() : null,
      expected: typeof info.expected === 'string' ? info.expected.trim() : null,
      units: 'mm',
    };
    parts.set(designator, entry);
    if (entry.net !== null || entry.condition !== null || entry.expected !== null || /^TP\d+$/i.test(designator)) {
      testPoints.set(designator, entry);
    }
  }

  return {
    source: sourceLabel,
    boardId: typeof raw.board_id === 'string' ? raw.board_id.trim() : '',
    widthMm: typeof raw.width_mm === 'number' ? raw.width_mm : null,
    heightMm: typeof raw.height_mm === 'number' ? raw.height_mm : null,
    origin: typeof raw.origin === 'string' ? raw.origin.trim() : '',
    parts,
    testPoints,
  };
}

function loadOptionalPnpAndBom(manifest, manifestAbsPath, pcbIndex) {
  const exportDir = path.dirname(manifestAbsPath);
  const pcbs = Array.isArray(manifest.pcbs) ? manifest.pcbs : [];
  const pcb = pcbs[pcbIndex] || null;

  const pnpByDesignator = new Map();
  const bomByDesignator = new Map();
  let pnpFile = null;
  let bomFile = null;

  if (pcb && pcb.pnpCsv && typeof pcb.pnpCsv.name === 'string') {
    const pnpAbs = path.join(exportDir, path.basename(pcb.pnpCsv.name));
    if (fs.existsSync(pnpAbs) && fs.statSync(pnpAbs).isFile()) {
      pnpFile = pnpAbs;
      const rows = parseDelimitedText(decodeTextBuffer(fs.readFileSync(pnpAbs)));
      for (const row of rows) {
        const des = (row.Designator || '').trim();
        if (!des) continue;
        pnpByDesignator.set(des, {
          designator: des,
          device: (row.Device || '').trim(),
          footprint: (row.Footprint || '').trim(),
          midX: row['Mid X'] || '',
          midY: row['Mid Y'] || '',
          padX: row['Pad X'] || '',
          padY: row['Pad Y'] || '',
          comment: (row.Comment || '').trim(),
          value: (row.Value || '').trim(),
        });
      }
    }
  }

  if (pcb && pcb.bomCsv && typeof pcb.bomCsv.name === 'string') {
    const bomAbs = path.join(exportDir, path.basename(pcb.bomCsv.name));
    if (fs.existsSync(bomAbs) && fs.statSync(bomAbs).isFile()) {
      bomFile = bomAbs;
      const rows = parseDelimitedText(decodeTextBuffer(fs.readFileSync(bomAbs)));
      for (const row of rows) {
        const desList = (row.Designator || '')
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean);
        for (const des of desList) {
          bomByDesignator.set(des, {
            designator: des,
            comment: (row.Comment || '').trim(),
            footprint: (row.Footprint || '').trim(),
            value: (row.Value || '').trim(),
            manufacturerPart: (row['Manufacturer Part'] || '').trim(),
            manufacturer: (row.Manufacturer || '').trim(),
            supplierPart: (row['Supplier Part'] || '').trim(),
          });
        }
      }
    }
  }

  return { pnpByDesignator, bomByDesignator, pnpFile, bomFile };
}

module.exports = {
  toPosixPath,
  toDisplayPath,
  decodeTextBuffer,
  parseDelimitedText,
  readRequiredFile,
  readRequiredJson,
  layerToName,
  layerToSide,
  parseManifest,
  resolveNetsFilePath,
  parseNetsJson,
  parseTestPointsCsv,
  parseBoardJson,
  loadOptionalPnpAndBom,
};
