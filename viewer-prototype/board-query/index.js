'use strict';

const path = require('node:path');
const { BoardQueryError, ERROR_CODES } = require('./errors');
const {
  toDisplayPath,
  layerToName,
  layerToSide,
  parseManifest,
  resolveNetsFilePath,
  parseNetsJson,
  parseTestPointsCsv,
  parseBoardJson,
  loadOptionalPnpAndBom,
} = require('./parsers');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const DEFAULT_PATHS = Object.freeze({
  manifest: 'viewer-prototype/exports/hackflows/manifest.json',
  testPointsCsv: '项目资料/调试验收/测点.csv',
  boardJson: 'team-kit/board.json',
});

const DESIGN_EXPECTATION_DISCLAIMER =
  '仅设计预期（静态工程参考值），非实测值，不可据此标为实测或单独判定 F2 等硬件故障。';

function roundNumber(value, decimals = 6) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function calcDelta(a, b) {
  const dx = roundNumber(a.x - b.x);
  const dy = roundNumber(a.y - b.y);
  const distanceMm = roundNumber(Math.hypot(dx, dy));
  return { dx, dy, distanceMm };
}

function extractBoardProjectBase(boardId) {
  if (!boardId || typeof boardId !== 'string') return '';
  return boardId.trim().replace(/[-_]?v\d+(?:\.\d+)*$/i, '').trim();
}

function resolveOptionPath(inputPath, baseDir) {
  if (!inputPath) return null;
  return path.isAbsolute(inputPath) ? inputPath : path.resolve(baseDir, inputPath);
}

function isLikelyTestPoint(comp, bomEntry, pnpEntry) {
  if (/^TP\d+$/i.test(comp.designator)) return true;
  const footprint = (pnpEntry?.footprint || bomEntry?.footprint || '').toUpperCase();
  if (footprint.includes('TESTPOINT')) return true;
  return false;
}

function normalizeNonEmptyQuery(value, fieldName) {
  if (value === undefined || value === null) {
    throw new BoardQueryError(
      ERROR_CODES.INVALID_QUERY,
      `查询参数 ${fieldName} 不能为空`,
      { field: fieldName },
    );
  }
  const text = String(value).trim();
  if (!text) {
    throw new BoardQueryError(
      ERROR_CODES.INVALID_QUERY,
      `查询参数 ${fieldName} 不能为空字符串`,
      { field: fieldName },
    );
  }
  return text;
}

function evaluateReferenceApplicability(projectName, csvData, boardData, options) {
  const hasCsv = Boolean(csvData);
  const hasBoard = Boolean(boardData);
  if (!hasCsv && !hasBoard) {
    return {
      applicable: false,
      reason: 'no_reference_provided',
      expectedProject: null,
      actualProject: projectName,
      details: '未提供测点参考文件，不附加任何设计预期。',
    };
  }

  let inferredProject = options.referenceProjectName
    ? String(options.referenceProjectName).trim()
    : '';

  if (!inferredProject && boardData && boardData.boardId) {
    inferredProject = extractBoardProjectBase(boardData.boardId);
  }
  if (!inferredProject && options.isDefaultCsvPath) {
    inferredProject = 'hackflows';
  }

  if (inferredProject && inferredProject.toLowerCase() !== projectName.toLowerCase()) {
    return {
      applicable: false,
      reason: 'project_mismatch',
      expectedProject: inferredProject,
      actualProject: projectName,
      boardId: boardData?.boardId || null,
      csvVersions: csvData?.versions || [],
      details: `参考文件归属工程 "${inferredProject}" 与当前导出工程 "${projectName}" 不一致，已拒绝将旧板预期套用于当前工程。`,
    };
  }

  return {
    applicable: true,
    reason: 'matched',
    expectedProject: inferredProject || projectName,
    actualProject: projectName,
    boardId: boardData?.boardId || null,
    csvVersions: csvData?.versions || [],
    details: '参考文件与当前导出工程匹配，可作为设计预期交叉核对依据（非实测值）。',
  };
}

/**
 * Create a read-only offline board query and verification instance.
 *
 * @param {object} [options]
 * @param {string} [options.repoRoot] Base directory for resolving relative paths. Defaults to workspace root.
 * @param {string} [options.manifestPath] Path to manifest.json (relative to repoRoot or absolute).
 * @param {string} [options.netsPath] Optional explicit path to *_nets.json. Auto-located relative to manifest.json when omitted.
 * @param {number} [options.pcbIndex=0] PCB index in manifest.pcbs.
 * @param {string|null} [options.testPointsCsvPath] Path to test points CSV (defaults to 项目资料/调试验收/测点.csv only when using default manifest).
 * @param {string|null} [options.boardJsonPath] Path to board.json (defaults to team-kit/board.json only when using default manifest).
 * @param {boolean} [options.useDefaultReferences=true] Whether to attach default 项目资料/调试验收/测点.csv & team-kit/board.json for the default manifest.
 * @param {string} [options.referenceProjectName] Optional expected project name for custom reference files.
 * @param {number} [options.componentCenterToleranceMm=0.005] Tolerance (mm) for component center coordinate matching.
 * @param {number} [options.padOffsetWarningMm=0.05] Threshold (mm) above which single-pin test point pad offset escalates to warning.
 */
function createBoardQuery(options = {}) {
  const repoRoot = options.repoRoot ? path.resolve(options.repoRoot) : REPO_ROOT;
  const pcbIndex = Number.isInteger(options.pcbIndex) ? options.pcbIndex : 0;
  const componentCenterToleranceMm =
    typeof options.componentCenterToleranceMm === 'number'
      ? options.componentCenterToleranceMm
      : 0.005;
  const padOffsetWarningMm =
    typeof options.padOffsetWarningMm === 'number' ? options.padOffsetWarningMm : 0.05;

  const usingDefaultManifest = options.manifestPath === undefined;
  const useDefaultReferences = options.useDefaultReferences !== false;

  const manifestAbsPath = resolveOptionPath(
    usingDefaultManifest ? DEFAULT_PATHS.manifest : options.manifestPath,
    repoRoot,
  );
  const explicitNetsAbsPath = options.netsPath
    ? resolveOptionPath(options.netsPath, repoRoot)
    : null;

  const defaultCsvAbsPath = resolveOptionPath(DEFAULT_PATHS.testPointsCsv, repoRoot);
  const defaultBoardAbsPath = resolveOptionPath(DEFAULT_PATHS.boardJson, repoRoot);

  let csvAbsPath = null;
  if (options.testPointsCsvPath !== undefined) {
    csvAbsPath = options.testPointsCsvPath
      ? resolveOptionPath(options.testPointsCsvPath, repoRoot)
      : null;
  } else if (usingDefaultManifest && useDefaultReferences) {
    csvAbsPath = defaultCsvAbsPath;
  }

  let boardAbsPath = null;
  if (options.boardJsonPath !== undefined) {
    boardAbsPath = options.boardJsonPath
      ? resolveOptionPath(options.boardJsonPath, repoRoot)
      : null;
  } else if (usingDefaultManifest && useDefaultReferences) {
    boardAbsPath = defaultBoardAbsPath;
  }

  // Load primary export files
  const manifest = parseManifest(manifestAbsPath, repoRoot);
  const netsResolution = resolveNetsFilePath(
    manifest,
    manifestAbsPath,
    pcbIndex,
    explicitNetsAbsPath,
    repoRoot,
  );
  const netsData = parseNetsJson(netsResolution.absPath, repoRoot);
  const optionalEnrichment = loadOptionalPnpAndBom(manifest, manifestAbsPath, pcbIndex);

  // Load reference files if requested
  const csvData = csvAbsPath ? parseTestPointsCsv(csvAbsPath, repoRoot) : null;
  const boardData = boardAbsPath ? parseBoardJson(boardAbsPath, repoRoot) : null;

  const manifestDisplayPath = toDisplayPath(manifestAbsPath, repoRoot);
  const netsDisplayPath = toDisplayPath(netsResolution.absPath, repoRoot);

  const sourceInfo = Object.freeze({
    projectName: manifest.project.name.trim(),
    projectUuid: typeof manifest.project.uuid === 'string' ? manifest.project.uuid : null,
    pcbName: netsData.pcbName,
    exportedAt: manifest.exportedAt,
    manifestFile: manifestDisplayPath,
    netsFile: netsDisplayPath,
    units: netsData.units,
  });

  const referenceApplicability = evaluateReferenceApplicability(
    sourceInfo.projectName,
    csvData,
    boardData,
    {
      referenceProjectName: options.referenceProjectName,
      isDefaultCsvPath: Boolean(csvAbsPath && path.resolve(csvAbsPath) === path.resolve(defaultCsvAbsPath)),
    },
  );

  // Index components and detect duplicates
  const componentsByDesignator = new Map();
  const duplicateDesignatorMap = new Map();
  const netsIndex = new Map();

  for (const comp of netsData.components) {
    if (!componentsByDesignator.has(comp.designator)) {
      componentsByDesignator.set(comp.designator, [comp]);
    } else {
      componentsByDesignator.get(comp.designator).push(comp);
    }
  }

  for (const [designator, list] of componentsByDesignator.entries()) {
    if (list.length > 1) {
      duplicateDesignatorMap.set(designator, list);
    }
  }

  // Build net reverse-lookup index from component pins
  for (const comp of netsData.components) {
    for (const pin of comp.pins) {
      if (!pin.net) continue;
      if (!netsIndex.has(pin.net)) {
        netsIndex.set(pin.net, []);
      }
      netsIndex.get(pin.net).push({ comp, pin });
    }
  }

  function getEnrichment(designator) {
    const pnp = optionalEnrichment.pnpByDesignator.get(designator) || null;
    const bom = optionalEnrichment.bomByDesignator.get(designator) || null;
    const boardPart =
      referenceApplicability.applicable && boardData
        ? boardData.parts.get(designator) || null
        : null;

    return {
      model: pnp?.device || bom?.manufacturerPart || bom?.comment || boardPart?.model || '',
      footprint: pnp?.footprint || bom?.footprint || '',
      value: pnp?.value || bom?.value || '',
      pnp,
      bom,
    };
  }

  function buildTestPointSpec(comp, isTp) {
    const csvEntry = csvData ? csvData.byDesignator.get(comp.designator) || null : null;
    const boardEntry = boardData ? boardData.testPoints.get(comp.designator) || null : null;

    if (!isTp && !csvEntry && !boardEntry) {
      return null;
    }

    if (!referenceApplicability.applicable) {
      return {
        applicable: false,
        reason: referenceApplicability.reason,
        valueKind: 'design_expectation',
        isMeasured: false,
        canConcludeFault: false,
        condition: null,
        expected: null,
        disclaimer: `${referenceApplicability.details} ${DESIGN_EXPECTATION_DISCLAIMER}`,
        sources: [],
      };
    }

    if (!csvEntry && !boardEntry) {
      return {
        applicable: false,
        reason: 'not_in_reference',
        valueKind: 'design_expectation',
        isMeasured: false,
        canConcludeFault: false,
        condition: null,
        expected: null,
        disclaimer: `参考文件中未定义测点 ${comp.designator} 的条件与设计预期。`,
        sources: [],
      };
    }

    // Check net agreement before exposing any design expectation
    const exportPinNets = Array.from(new Set(comp.pins.map((p) => p.net).filter(Boolean)));
    const exportNet = exportPinNets.length === 1 ? exportPinNets[0] : exportPinNets.join(',');
    const refNets = [];
    if (csvEntry && csvEntry.net) refNets.push({ source: csvData.source, net: csvEntry.net });
    if (boardEntry && boardEntry.net) refNets.push({ source: boardData.source, net: boardEntry.net });

    const netMismatch = refNets.some((ref) => ref.net !== exportNet);
    if (netMismatch) {
      return {
        applicable: false,
        reason: 'net_mismatch',
        valueKind: 'design_expectation',
        isMeasured: false,
        canConcludeFault: false,
        condition: null,
        expected: null,
        exportNet,
        referenceNets: refNets,
        disclaimer: `测点 ${comp.designator} 导出网络 (${exportNet || '无'}) 与参考文件网络不一致，已禁用旧设计预期，不可猜测或沿用。`,
        sources: refNets.map((r) => r.source),
      };
    }

    // Check condition/expected agreement between csv and board.json when both exist
    if (
      csvEntry &&
      boardEntry &&
      ((csvEntry.condition && boardEntry.condition && csvEntry.condition !== boardEntry.condition) ||
        (csvEntry.expected && boardEntry.expected && csvEntry.expected !== boardEntry.expected))
    ) {
      return {
        applicable: false,
        reason: 'reference_expectation_conflict',
        valueKind: 'design_expectation',
        isMeasured: false,
        canConcludeFault: false,
        condition: null,
        expected: null,
        disclaimer: `参考文件之间对测点 ${comp.designator} 的条件或设计预期不一致，已拒绝猜值。`,
        sources: [csvData.source, boardData.source],
      };
    }

    const sources = [];
    if (csvEntry) sources.push(csvData.source);
    if (boardEntry) sources.push(boardData.source);

    return {
      applicable: true,
      reason: 'matched',
      valueKind: 'design_expectation',
      isMeasured: false,
      canConcludeFault: false,
      boardVersion: csvEntry?.version || null,
      boardId: boardData?.boardId || null,
      expectedNet: csvEntry?.net || boardEntry?.net || exportNet,
      condition: csvEntry?.condition || boardEntry?.condition || '',
      expected: csvEntry?.expected || boardEntry?.expected || '',
      disclaimer: DESIGN_EXPECTATION_DISCLAIMER,
      sources,
    };
  }

  function formatComponentCenter(comp) {
    return {
      x: comp.x,
      y: comp.y,
      units: sourceInfo.units,
      layer: comp.layer,
      side: layerToSide(comp.layer),
      rotationDeg: comp.rotation,
      coordinateKind: 'component_center',
      source: sourceInfo.netsFile,
    };
  }

  function formatPadCenter(pin) {
    return {
      x: pin.x,
      y: pin.y,
      units: sourceInfo.units,
      layer: pin.layer,
      layerName: layerToName(pin.layer),
      coordinateKind: 'pad_center',
      source: sourceInfo.netsFile,
    };
  }

  function getUniqueComponentOrThrow(designator) {
    const clean = normalizeNonEmptyQuery(designator, 'designator');
    const list = componentsByDesignator.get(clean);
    if (!list || list.length === 0) {
      throw new BoardQueryError(
        ERROR_CODES.UNKNOWN_DESIGNATOR,
        `未知位号: ${clean} (工程 ${sourceInfo.projectName})`,
        { designator: clean, projectName: sourceInfo.projectName },
      );
    }
    if (list.length > 1) {
      throw new BoardQueryError(
        ERROR_CODES.DUPLICATE_DESIGNATOR,
        `位号 ${clean} 在网表文件中重复出现 ${list.length} 次，拒绝猜值`,
        {
          designator: clean,
          count: list.length,
          indices: list.map((c) => c.index),
          source: sourceInfo.netsFile,
        },
      );
    }
    return list[0];
  }

  function queryDesignator(designator) {
    const comp = getUniqueComponentOrThrow(designator);
    const enrichment = getEnrichment(comp.designator);
    const isTp = isLikelyTestPoint(comp, enrichment.bom, enrichment.pnp);
    const pinNets = Array.from(new Set(comp.pins.map((p) => p.net).filter(Boolean)));
    const componentCenter = formatComponentCenter(comp);

    return {
      queryType: 'designator',
      query: { designator: comp.designator },
      source: { ...sourceInfo },
      designator: comp.designator,
      rawName: comp.rawName,
      model: enrichment.model,
      footprint: enrichment.footprint,
      value: enrichment.value,
      isTestPoint: isTp,
      units: sourceInfo.units,
      coordinateSystem: {
        origin: (referenceApplicability.applicable && boardData?.origin) || 'pcb_export_origin',
        units: sourceInfo.units,
      },
      componentCenter,
      bbox: comp.bbox ? { ...comp.bbox, units: sourceInfo.units } : null,
      nets: pinNets,
      pins: comp.pins.map((pin) => {
        const padCenter = formatPadCenter(pin);
        const delta = calcDelta(padCenter, componentCenter);
        return {
          padNumber: pin.padNumber,
          net: pin.net,
          connected: Boolean(pin.net),
          padCenter,
          offsetFromComponentCenter: {
            dx: delta.dx,
            dy: delta.dy,
            distanceMm: delta.distanceMm,
            units: sourceInfo.units,
          },
        };
      }),
      testPointSpec: buildTestPointSpec(comp, isTp),
    };
  }

  function queryPad(designator, padNumber) {
    const comp = getUniqueComponentOrThrow(designator);
    const cleanPad = normalizeNonEmptyQuery(padNumber, 'padNumber');
    const matchedPins = comp.pins.filter((p) => p.padNumber === cleanPad);

    if (matchedPins.length === 0) {
      throw new BoardQueryError(
        ERROR_CODES.UNKNOWN_PAD,
        `位号 ${comp.designator} 不存在焊盘号 "${cleanPad}"`,
        {
          designator: comp.designator,
          padNumber: cleanPad,
          availablePads: comp.pins.map((p) => p.padNumber),
        },
      );
    }
    if (matchedPins.length > 1) {
      throw new BoardQueryError(
        ERROR_CODES.DUPLICATE_PAD,
        `位号 ${comp.designator} 存在多个相同焊盘号 "${cleanPad}"，拒绝猜值`,
        { designator: comp.designator, padNumber: cleanPad, count: matchedPins.length },
      );
    }

    const pin = matchedPins[0];
    const enrichment = getEnrichment(comp.designator);
    const isTp = isLikelyTestPoint(comp, enrichment.bom, enrichment.pnp);
    const componentCenter = formatComponentCenter(comp);
    const padCenter = formatPadCenter(pin);
    const delta = calcDelta(padCenter, componentCenter);

    return {
      queryType: 'pad',
      query: { designator: comp.designator, padNumber: cleanPad },
      source: { ...sourceInfo },
      designator: comp.designator,
      padNumber: pin.padNumber,
      net: pin.net,
      connected: Boolean(pin.net),
      model: enrichment.model,
      footprint: enrichment.footprint,
      isTestPoint: isTp,
      units: sourceInfo.units,
      componentCenter,
      padCenter,
      offsetFromComponentCenter: {
        dx: delta.dx,
        dy: delta.dy,
        distanceMm: delta.distanceMm,
        units: sourceInfo.units,
      },
      componentNets: Array.from(new Set(comp.pins.map((p) => p.net).filter(Boolean))),
      testPointSpec: buildTestPointSpec(comp, isTp),
    };
  }

  function queryNet(netName) {
    const cleanNet = normalizeNonEmptyQuery(netName, 'net');
    const entries = netsIndex.get(cleanNet);
    if (!entries || entries.length === 0) {
      throw new BoardQueryError(
        ERROR_CODES.UNKNOWN_NET,
        `未知网络: ${cleanNet} (工程 ${sourceInfo.projectName})`,
        { net: cleanNet, projectName: sourceInfo.projectName },
      );
    }

    // Refuse ambiguous reverse lookup if any involved component has duplicate designators
    const duplicatedOnNet = [];
    for (const { comp } of entries) {
      if (duplicateDesignatorMap.has(comp.designator) && !duplicatedOnNet.includes(comp.designator)) {
        duplicatedOnNet.push(comp.designator);
      }
    }
    if (duplicatedOnNet.length > 0) {
      throw new BoardQueryError(
        ERROR_CODES.DUPLICATE_DESIGNATOR,
        `网络 ${cleanNet} 关联器件中存在重复位号 (${duplicatedOnNet.join(', ')})，拒绝猜值`,
        { net: cleanNet, duplicateDesignators: duplicatedOnNet, source: sourceInfo.netsFile },
      );
    }

    const grouped = new Map();
    const pads = [];

    for (const { comp, pin } of entries) {
      const enrichment = getEnrichment(comp.designator);
      const isTp = isLikelyTestPoint(comp, enrichment.bom, enrichment.pnp);
      const componentCenter = formatComponentCenter(comp);
      const padCenter = formatPadCenter(pin);

      pads.push({
        designator: comp.designator,
        padNumber: pin.padNumber,
        net: pin.net,
        isTestPoint: isTp,
        padCenter,
        componentCenter,
      });

      if (!grouped.has(comp.designator)) {
        grouped.set(comp.designator, {
          designator: comp.designator,
          model: enrichment.model,
          footprint: enrichment.footprint,
          isTestPoint: isTp,
          componentCenter,
          padsOnNet: [],
          testPointSpec: buildTestPointSpec(comp, isTp),
        });
      }
      grouped.get(comp.designator).padsOnNet.push({
        padNumber: pin.padNumber,
        net: pin.net,
        padCenter,
      });
    }

    const components = Array.from(grouped.values());
    const testPoints = components
      .filter((c) => c.isTestPoint)
      .map((c) => ({
        designator: c.designator,
        componentCenter: c.componentCenter,
        padsOnNet: c.padsOnNet,
        testPointSpec: c.testPointSpec,
      }));

    return {
      queryType: 'net',
      query: { net: cleanNet },
      source: { ...sourceInfo },
      net: cleanNet,
      units: sourceInfo.units,
      componentCount: components.length,
      padCount: pads.length,
      components,
      pads,
      testPoints,
    };
  }

  function getSummary() {
    const testPointsInExport = [];
    for (const [designator, list] of componentsByDesignator.entries()) {
      const first = list[0];
      const enrichment = getEnrichment(designator);
      if (isLikelyTestPoint(first, enrichment.bom, enrichment.pnp)) {
        testPointsInExport.push(designator);
      }
    }

    let totalPads = 0;
    for (const comp of netsData.components) {
      totalPads += comp.pins.length;
    }

    return {
      source: { ...sourceInfo },
      counts: {
        declaredComponentCount: netsData.declaredComponentCount,
        actualComponentEntries: netsData.components.length,
        uniqueDesignatorCount: componentsByDesignator.size,
        duplicateDesignatorCount: duplicateDesignatorMap.size,
        testPointCount: testPointsInExport.length,
        netCount: netsIndex.size,
        padCount: totalPads,
        trackCount: netsData.trackCount,
        viaCount: netsData.viaCount,
      },
      references: {
        applicable: referenceApplicability.applicable,
        reason: referenceApplicability.reason,
        testPointsCsv: csvData ? csvData.source : null,
        boardJson: boardData ? boardData.source : null,
        boardId: boardData?.boardId || null,
        csvVersions: csvData?.versions || [],
      },
    };
  }

  function verify(verifyOptions = {}) {
    const errors = [];
    const notices = [];

    // 1. Check manifest & nets resolution metadata notices
    if (!netsResolution.listedInManifest && netsResolution.resolutionMode !== 'explicit_option') {
      notices.push({
        type: 'nets_file_not_listed_in_manifest',
        severity: 'info',
        message: `manifest.json 未显式列出网表文件，已按相对路径规则定位同目录文件 ${sourceInfo.netsFile}`,
        sources: [sourceInfo.manifestFile, sourceInfo.netsFile],
        resolutionMode: netsResolution.resolutionMode,
      });
    }

    const absoluteManifestPaths = (Array.isArray(manifest.files) ? manifest.files : []).filter(
      (f) => f && typeof f.path === 'string' && path.isAbsolute(f.path),
    );
    if (absoluteManifestPaths.length > 0) {
      notices.push({
        type: 'manifest_contains_absolute_paths',
        severity: 'info',
        message: `manifest.json 中包含 ${absoluteManifestPaths.length} 条宿主机绝对路径记录，查询模块已忽略绝对路径并统一按相对路径定位文件。`,
        sources: [sourceInfo.manifestFile],
      });
    }

    const templateNameCount = netsData.components.filter((c) => /^=\{.+\}$/.test(c.rawName)).length;
    if (templateNameCount > 0) {
      notices.push({
        type: 'nets_component_name_templates',
        severity: 'info',
        message: `网表 JSON 中有 ${templateNameCount} 个器件的 name 字段为未展开模板（如 "={Manufacturer Part}" / "={Value}"），器件型号优先从同目录 PnP/BOM 或适用参考文件补充。`,
        sources: [sourceInfo.netsFile],
      });
    }

    // 2. Duplicate designators & declared componentCount check
    for (const [designator, list] of duplicateDesignatorMap.entries()) {
      errors.push({
        type: 'duplicate_designator',
        severity: 'error',
        designator,
        count: list.length,
        indices: list.map((c) => c.index),
        message: `位号 ${designator} 在 ${sourceInfo.netsFile} 中重复出现 ${list.length} 次`,
        sources: [sourceInfo.netsFile],
      });
    }

    const uniqueDesignatorCount = componentsByDesignator.size;
    if (
      netsData.declaredComponentCount !== null &&
      netsData.declaredComponentCount !== uniqueDesignatorCount
    ) {
      errors.push({
        type: 'declared_component_count_mismatch',
        severity: 'error',
        declaredComponentCount: netsData.declaredComponentCount,
        actualComponentEntries: netsData.components.length,
        uniqueDesignatorCount,
        message: `${sourceInfo.netsFile} 声明 componentCount=${netsData.declaredComponentCount}，但实际唯一位号数为 ${uniqueDesignatorCount}（总条目 ${netsData.components.length}）`,
        sources: [sourceInfo.netsFile],
      });
    }

    // 3. Internal consistency inside nets.json: component.nets vs pins[].net
    for (const comp of netsData.components) {
      const pinNetSet = new Set(comp.pins.map((p) => p.net).filter(Boolean));
      const declaredNetSet = new Set(comp.declaredNets);
      const onlyInDeclared = Array.from(declaredNetSet).filter((n) => !pinNetSet.has(n));
      const onlyInPins = Array.from(pinNetSet).filter((n) => !declaredNetSet.has(n));
      if (onlyInDeclared.length > 0 || onlyInPins.length > 0) {
        errors.push({
          type: 'component_internal_net_mismatch',
          severity: 'error',
          designator: comp.designator,
          declaredNets: Array.from(declaredNetSet),
          pinNets: Array.from(pinNetSet),
          onlyInDeclared,
          onlyInPins,
          message: `器件 ${comp.designator} 的 component.nets 与 pins[].net 不一致`,
          sources: [sourceInfo.netsFile],
        });
      }
    }

    // 4. Collect test points from export (dynamic, no hardcoded counts!)
    const exportTestPointDesignators = [];
    for (const [designator, list] of componentsByDesignator.entries()) {
      const first = list[0];
      const enrichment = getEnrichment(designator);
      if (isLikelyTestPoint(first, enrichment.bom, enrichment.pnp)) {
        exportTestPointDesignators.push(designator);
      }
    }

    // 5. Optional caller-supplied expectedCounts check (never hardcoded in core!)
    if (verifyOptions.expectedCounts && typeof verifyOptions.expectedCounts === 'object') {
      const { components: expectedCompCount, testPoints: expectedTpCount } =
        verifyOptions.expectedCounts;
      if (Number.isInteger(expectedCompCount) && uniqueDesignatorCount !== expectedCompCount) {
        errors.push({
          type: 'expected_component_count_mismatch',
          severity: 'error',
          expected: expectedCompCount,
          actual: uniqueDesignatorCount,
          message: `期望唯一位号数 ${expectedCompCount}，实际为 ${uniqueDesignatorCount}`,
          sources: [sourceInfo.netsFile],
        });
      }
      if (Number.isInteger(expectedTpCount) && exportTestPointDesignators.length !== expectedTpCount) {
        errors.push({
          type: 'expected_test_point_count_mismatch',
          severity: 'error',
          expected: expectedTpCount,
          actual: exportTestPointDesignators.length,
          message: `期望测点数 ${expectedTpCount}，实际为 ${exportTestPointDesignators.length}`,
          sources: [sourceInfo.netsFile],
        });
      }
    }

    // 6. Reference applicability & cross-check
    if ((csvData || boardData) && !referenceApplicability.applicable) {
      errors.push({
        type: 'reference_project_mismatch',
        severity: 'error',
        expectedProject: referenceApplicability.expectedProject,
        actualProject: referenceApplicability.actualProject,
        message: referenceApplicability.details,
        sources: [sourceInfo.manifestFile, csvData?.source, boardData?.source].filter(Boolean),
      });
    }

    if (csvData && csvData.duplicates.length > 0) {
      errors.push({
        type: 'csv_duplicate_designator',
        severity: 'error',
        duplicates: csvData.duplicates,
        message: `${csvData.source} 存在重复测点位号: ${csvData.duplicates.join(', ')}`,
        sources: [csvData.source],
      });
    }

    const testPointChecks = [];
    const partCoordinateMismatches = [];

    if (referenceApplicability.applicable) {
      // 6a. Cross-check all board.json parts against export unique designators & component centers
      if (boardData) {
        const exportSet = new Set(componentsByDesignator.keys());
        const boardSet = new Set(boardData.parts.keys());
        const onlyInExport = Array.from(exportSet).filter((d) => !boardSet.has(d));
        const onlyInBoard = Array.from(boardSet).filter((d) => !exportSet.has(d));

        if (onlyInExport.length > 0 || onlyInBoard.length > 0) {
          errors.push({
            type: 'board_part_set_mismatch',
            severity: 'error',
            exportUniqueCount: exportSet.size,
            boardJsonCount: boardSet.size,
            onlyInExport,
            onlyInBoard,
            message: `导出唯一位号集合 (${exportSet.size}) 与 ${boardData.source} 器件集合 (${boardSet.size}) 不一致`,
            sources: [sourceInfo.netsFile, boardData.source],
          });
        }

        for (const [designator, boardPart] of boardData.parts.entries()) {
          const list = componentsByDesignator.get(designator);
          if (!list || list.length !== 1) continue;
          const comp = list[0];
          const delta = calcDelta(comp, boardPart);
          if (Math.abs(delta.dx) > componentCenterToleranceMm || Math.abs(delta.dy) > componentCenterToleranceMm) {
            const mismatch = {
              type: 'component_center_mismatch',
              severity: 'error',
              coordinateKind: 'component_center',
              designator,
              exportComponentCenter: { x: comp.x, y: comp.y, units: sourceInfo.units, source: sourceInfo.netsFile },
              referenceCenter: { x: boardPart.x, y: boardPart.y, units: boardPart.units, source: boardData.source },
              delta,
              message: `器件 ${designator} 器件中心坐标不一致: 导出 (${comp.x}, ${comp.y}) ${sourceInfo.units} vs ${boardData.source} (${boardPart.x}, ${boardPart.y}) ${boardPart.units}`,
              sources: [sourceInfo.netsFile, boardData.source],
            };
            partCoordinateMismatches.push(mismatch);
            errors.push(mismatch);
          }
        }
      }

      // 6b. Test point set comparison across export, CSV, and board.json
      const allTpDesignators = new Set(exportTestPointDesignators);
      if (csvData) {
        for (const d of csvData.byDesignator.keys()) allTpDesignators.add(d);
      }
      if (boardData) {
        for (const d of boardData.testPoints.keys()) allTpDesignators.add(d);
      }

      if (csvData && csvData.byDesignator.size !== exportTestPointDesignators.length) {
        errors.push({
          type: 'test_point_count_mismatch',
          severity: 'error',
          exportTestPointCount: exportTestPointDesignators.length,
          referenceTestPointCount: csvData.byDesignator.size,
          message: `导出测点数 (${exportTestPointDesignators.length}) 与 ${csvData.source} (${csvData.byDesignator.size}) 不一致`,
          sources: [sourceInfo.netsFile, csvData.source],
        });
      }
      if (boardData && boardData.testPoints.size !== exportTestPointDesignators.length) {
        errors.push({
          type: 'test_point_count_mismatch',
          severity: 'error',
          exportTestPointCount: exportTestPointDesignators.length,
          referenceTestPointCount: boardData.testPoints.size,
          message: `导出测点数 (${exportTestPointDesignators.length}) 与 ${boardData.source} 测点数 (${boardData.testPoints.size}) 不一致`,
          sources: [sourceInfo.netsFile, boardData.source],
        });
      }

      // 6c. Per-test-point net, coordinate (component center vs pad center), and expectation check
      for (const designator of allTpDesignators) {
        const compList = componentsByDesignator.get(designator) || [];
        const comp = compList.length === 1 ? compList[0] : null;
        const csvEntry = csvData ? csvData.byDesignator.get(designator) || null : null;
        const boardEntry = boardData ? boardData.testPoints.get(designator) || null : null;

        if (!comp && compList.length === 0) {
          errors.push({
            type: 'test_point_missing_in_export',
            severity: 'error',
            designator,
            message: `参考文件中的测点 ${designator} 在 ${sourceInfo.netsFile} 中不存在`,
            sources: [sourceInfo.netsFile, csvEntry ? csvData.source : null, boardEntry ? boardData.source : null].filter(Boolean),
          });
          continue;
        }
        if (!comp) {
          // Duplicate designator already reported above
          continue;
        }
        if (csvData && !csvEntry) {
          errors.push({
            type: 'test_point_missing_in_reference',
            severity: 'error',
            designator,
            message: `导出中的测点 ${designator} 在 ${csvData.source} 中缺失`,
            sources: [sourceInfo.netsFile, csvData.source],
          });
        }
        if (boardData && !boardEntry) {
          errors.push({
            type: 'test_point_missing_in_reference',
            severity: 'error',
            designator,
            message: `导出中的测点 ${designator} 在 ${boardData.source} 中缺失`,
            sources: [sourceInfo.netsFile, boardData.source],
          });
        }

        const primaryPin = comp.pins.find((p) => p.padNumber === '1') || comp.pins[0] || null;
        const exportPinNets = Array.from(new Set(comp.pins.map((p) => p.net).filter(Boolean)));
        const exportNet = primaryPin ? primaryPin.net : (exportPinNets[0] || '');
        const componentCenter = formatComponentCenter(comp);
        const padCenter = primaryPin ? formatPadCenter(primaryPin) : null;
        const padToComponentDelta = padCenter ? calcDelta(padCenter, componentCenter) : null;

        let netConsistent = true;
        if (csvEntry && csvEntry.net !== exportNet) {
          netConsistent = false;
          errors.push({
            type: 'test_point_net_mismatch',
            severity: 'error',
            designator,
            exportNet,
            referenceNet: csvEntry.net,
            message: `测点 ${designator} 网络不一致: ${sourceInfo.netsFile} 为 "${exportNet}"，${csvData.source} 为 "${csvEntry.net}"`,
            sources: [sourceInfo.netsFile, csvData.source],
          });
        }
        if (boardEntry && boardEntry.net !== null && boardEntry.net !== exportNet) {
          netConsistent = false;
          errors.push({
            type: 'test_point_net_mismatch',
            severity: 'error',
            designator,
            exportNet,
            referenceNet: boardEntry.net,
            message: `测点 ${designator} 网络不一致: ${sourceInfo.netsFile} 为 "${exportNet}"，${boardData.source} 为 "${boardEntry.net}"`,
            sources: [sourceInfo.netsFile, boardData.source],
          });
        }
        if (csvEntry && boardEntry && boardEntry.net !== null && csvEntry.net !== boardEntry.net) {
          netConsistent = false;
          errors.push({
            type: 'test_point_net_mismatch',
            severity: 'error',
            designator,
            csvNet: csvEntry.net,
            boardJsonNet: boardEntry.net,
            message: `参考文件间测点 ${designator} 网络不一致: ${csvData.source} 为 "${csvEntry.net}"，${boardData.source} 为 "${boardEntry.net}"`,
            sources: [csvData.source, boardData.source],
          });
        }

        // Compare component center vs CSV center
        let componentCenterConsistent = true;
        const csvCenter = csvEntry
          ? { x: csvEntry.x, y: csvEntry.y, units: csvEntry.units, source: csvData.source }
          : null;
        const boardJsonCenter = boardEntry
          ? { x: boardEntry.x, y: boardEntry.y, units: boardEntry.units, source: boardData.source }
          : null;

        if (csvCenter) {
          const delta = calcDelta(componentCenter, csvCenter);
          if (Math.abs(delta.dx) > componentCenterToleranceMm || Math.abs(delta.dy) > componentCenterToleranceMm) {
            componentCenterConsistent = false;
            errors.push({
              type: 'component_center_mismatch',
              severity: 'error',
              coordinateKind: 'component_center',
              designator,
              exportComponentCenter: { x: componentCenter.x, y: componentCenter.y, units: componentCenter.units, source: sourceInfo.netsFile },
              referenceCenter: csvCenter,
              delta,
              message: `测点 ${designator} 器件中心坐标不一致: ${sourceInfo.netsFile} (${componentCenter.x}, ${componentCenter.y}) ${componentCenter.units} vs ${csvData.source} (${csvCenter.x}, ${csvCenter.y}) ${csvCenter.units}`,
              sources: [sourceInfo.netsFile, csvData.source],
            });
          }
        }
        if (boardJsonCenter) {
          const delta = calcDelta(componentCenter, boardJsonCenter);
          if (Math.abs(delta.dx) > componentCenterToleranceMm || Math.abs(delta.dy) > componentCenterToleranceMm) {
            componentCenterConsistent = false;
          }
        }

        // Report pad center vs component center difference explicitly
        if (padToComponentDelta && padToComponentDelta.distanceMm > 0) {
          notices.push({
            type: 'pad_center_vs_component_center_offset',
            severity: padToComponentDelta.distanceMm > padOffsetWarningMm ? 'warning' : 'info',
            coordinateKind: 'pad_center_vs_component_center',
            designator,
            padNumber: primaryPin.padNumber,
            componentCenter: { x: componentCenter.x, y: componentCenter.y, units: componentCenter.units, source: sourceInfo.netsFile },
            padCenter: { x: padCenter.x, y: padCenter.y, units: padCenter.units, layer: padCenter.layer, layerName: padCenter.layerName, source: sourceInfo.netsFile },
            delta: padToComponentDelta,
            message: `测点 ${designator} 器件中心 (${componentCenter.x}, ${componentCenter.y}) ${componentCenter.units} 与 ${primaryPin.padNumber} 脚焊盘中心 (${padCenter.x}, ${padCenter.y}) ${padCenter.units} 存在 (${padToComponentDelta.dx}, ${padToComponentDelta.dy}) ${componentCenter.units} 偏移`,
            sources: [sourceInfo.netsFile, csvData?.source, boardData?.source].filter(Boolean),
          });
        }

        // Cross-check condition & expected between CSV and board.json
        if (csvEntry && boardEntry) {
          if ((csvEntry.condition || '') !== (boardEntry.condition || '') || (csvEntry.expected || '') !== (boardEntry.expected || '')) {
            errors.push({
              type: 'test_point_expectation_mismatch',
              severity: 'error',
              designator,
              csv: { condition: csvEntry.condition, expected: csvEntry.expected },
              boardJson: { condition: boardEntry.condition, expected: boardEntry.expected },
              message: `测点 ${designator} 条件或设计预期在 ${csvData.source} 与 ${boardData.source} 间不一致`,
              sources: [csvData.source, boardData.source],
            });
          }
        }

        const tpSpec = buildTestPointSpec(comp, true);
        testPointChecks.push({
          designator,
          exportNet,
          csvNet: csvEntry?.net ?? null,
          boardJsonNet: boardEntry?.net ?? null,
          netConsistent,
          componentCenter,
          padCenter: primaryPin ? { padNumber: primaryPin.padNumber, ...padCenter } : null,
          padToComponentDelta,
          csvCenter,
          boardJsonCenter,
          componentCenterConsistent,
          testPointSpec: tpSpec,
        });
      }
    } else {
      // Even without applicable reference files, record export test point coordinates (distinguishing component vs pad center)
      for (const designator of exportTestPointDesignators) {
        const list = componentsByDesignator.get(designator) || [];
        if (list.length !== 1) continue;
        const comp = list[0];
        const primaryPin = comp.pins.find((p) => p.padNumber === '1') || comp.pins[0] || null;
        const componentCenter = formatComponentCenter(comp);
        const padCenter = primaryPin ? formatPadCenter(primaryPin) : null;
        const padToComponentDelta = padCenter ? calcDelta(padCenter, componentCenter) : null;
        if (padToComponentDelta && padToComponentDelta.distanceMm > 0) {
          notices.push({
            type: 'pad_center_vs_component_center_offset',
            severity: padToComponentDelta.distanceMm > padOffsetWarningMm ? 'warning' : 'info',
            coordinateKind: 'pad_center_vs_component_center',
            designator,
            padNumber: primaryPin.padNumber,
            componentCenter: { x: componentCenter.x, y: componentCenter.y, units: componentCenter.units, source: sourceInfo.netsFile },
            padCenter: { x: padCenter.x, y: padCenter.y, units: padCenter.units, layer: padCenter.layer, layerName: padCenter.layerName, source: sourceInfo.netsFile },
            delta: padToComponentDelta,
            message: `测点 ${designator} 器件中心 (${componentCenter.x}, ${componentCenter.y}) ${componentCenter.units} 与 ${primaryPin.padNumber} 脚焊盘中心 (${padCenter.x}, ${padCenter.y}) ${padCenter.units} 存在 (${padToComponentDelta.dx}, ${padToComponentDelta.dy}) ${componentCenter.units} 偏移`,
            sources: [sourceInfo.netsFile],
          });
        }
        testPointChecks.push({
          designator,
          exportNet: primaryPin ? primaryPin.net : '',
          csvNet: null,
          boardJsonNet: null,
          netConsistent: null,
          componentCenter,
          padCenter: primaryPin ? { padNumber: primaryPin.padNumber, ...padCenter } : null,
          padToComponentDelta,
          csvCenter: null,
          boardJsonCenter: null,
          componentCenterConsistent: null,
          testPointSpec: buildTestPointSpec(comp, true),
        });
      }
    }

    return {
      ok: errors.length === 0,
      source: { ...sourceInfo },
      references: {
        applicable: referenceApplicability.applicable,
        reason: referenceApplicability.reason,
        details: referenceApplicability.details,
        testPointsCsv: csvData ? csvData.source : null,
        boardJson: boardData ? boardData.source : null,
        boardId: boardData?.boardId || null,
        csvVersions: csvData?.versions || [],
      },
      counts: {
        declaredComponentCount: netsData.declaredComponentCount,
        actualComponentEntries: netsData.components.length,
        uniqueDesignatorCount,
        duplicateDesignatorCount: duplicateDesignatorMap.size,
        testPointCount: exportTestPointDesignators.length,
        csvTestPointCount: csvData ? csvData.byDesignator.size : null,
        boardJsonPartCount: boardData ? boardData.parts.size : null,
        boardJsonTestPointCount: boardData ? boardData.testPoints.size : null,
        netCount: netsIndex.size,
      },
      tolerances: {
        componentCenterToleranceMm,
        padOffsetWarningMm,
      },
      errorCount: errors.length,
      noticeCount: notices.length,
      errors,
      notices,
      testPointChecks,
    };
  }

  return Object.freeze({
    source: sourceInfo,
    getSummary,
    queryDesignator,
    queryByDesignator: queryDesignator,
    queryPad,
    queryByDesignatorAndPad: queryPad,
    queryNet,
    queryByNet: queryNet,
    verify,
    verifyConsistency: verify,
  });
}

module.exports = {
  REPO_ROOT,
  DEFAULT_PATHS,
  DESIGN_EXPECTATION_DISCLAIMER,
  BoardQueryError,
  ERROR_CODES,
  createBoardQuery,
  loadBoardQuery: createBoardQuery,
};
