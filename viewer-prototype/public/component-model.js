// Pure browser- and Node-compatible component data, attribute formatting, and 3D hit-testing module.

const TEMPLATE_EXPR_RE = /^(?:=\{[^}]+\}|\$\{[^}]+\}|@[A-Za-z0-9_.\s]+)$/;

export function cleanField(value) {
  if (value === undefined || value === null) return '';
  const text = String(value).trim();
  if (!text) return '';
  if (TEMPLATE_EXPR_RE.test(text) || /^=\{.*\}$/.test(text)) return '';
  return text;
}

export function expandDesignators(raw) {
  if (!raw) return [];
  return String(raw)
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseMm(val) {
  if (val === undefined || val === null || val === '') return null;
  const n = parseFloat(String(val).replace(/mm/i, '').trim());
  return Number.isFinite(n) ? n : null;
}

export function normalizeSide(layer) {
  if (layer === 2 || layer === '2') return 'B';
  if (layer === 1 || layer === '1') return 'T';
  const s = String(layer || '').trim().toUpperCase();
  if (s === 'B' || s === 'BOTTOM' || s === '底层' || s === '底面') return 'B';
  if (s === 'T' || s === 'TOP' || s === '顶层' || s === '顶面') return 'T';
  return 'T';
}

export function sideLabel(side) {
  return side === 'B' ? '底面 (Bottom)' : '顶面 (Top)';
}

export function validateHttpUrl(raw) {
  const text = cleanField(raw);
  if (!text) return null;
  try {
    const u = new URL(text);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const lower = u.href.toLowerCase();
    const isDatasheet = lower.includes('datasheet') || lower.endsWith('.pdf');
    return {
      url: u.href,
      label: isDatasheet ? '数据手册' : '商品页 / 资料页',
    };
  } catch {
    return null;
  }
}

export function comparePadNumbers(a, b) {
  const sa = String(a ?? '').trim();
  const sb = String(b ?? '').trim();
  const na = Number(sa);
  const nb = Number(sb);
  const aIsNum = sa !== '' && Number.isFinite(na);
  const bIsNum = sb !== '' && Number.isFinite(nb);
  if (aIsNum && bIsNum) return na - nb;
  if (aIsNum) return -1;
  if (bIsNum) return 1;
  return sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' });
}

export function shortenFootprint(fp) {
  const s = cleanField(fp);
  if (!s) return '未提供';
  // Examples: LQFP-48_L7.0-W7.0-P0.50-LS9.0-BL -> LQFP-48
  const m = s.match(/^([A-Z0-9-]+?)(?:_L\d|_BD\d|_P\d|\s)/i);
  if (m && m[1].length >= 3) return m[1];
  return s;
}

/**
 * Infer real component category from footprint, device, comment, type first (never blindly by designator prefix like F2 -> fuse).
 */
export function classifyComponent({ designator, footprint, device, comment, type, mpn }) {
  const fp = (footprint || '').toUpperCase();
  const dev = (device || '').toUpperCase();
  const cmt = (comment || '').toUpperCase();
  const typ = (type || '').toUpperCase();
  const part = (mpn || '').toUpperCase();
  const des = (designator || '').toUpperCase();
  const combined = `${fp} ${dev} ${cmt} ${typ} ${part}`;

  if (fp.includes('TESTPOINT') || cmt.includes('测试点') || /^TP\d+$/.test(des)) {
    return { kind: 'testpoint', label: '测试点' };
  }
  if (fp.includes('HDR-') || dev.includes('HDR-') || cmt.includes('HDR-') || combined.includes('PINHEADER') || combined.includes('排针') || combined.includes('排母')) {
    return { kind: 'header', label: '排针 / 连接器' };
  }
  if (combined.includes('TYPE-C') || combined.includes('USB')) {
    return { kind: 'connector', label: 'USB 连接器' };
  }
  if (combined.includes('BSMD') || combined.includes('FUSE') || combined.includes('PPTC') || combined.includes('保险丝')) {
    return { kind: 'fuse', label: '自恢复保险丝' };
  }
  if (typ.includes('电阻') || /^R\d{4}\b/.test(fp) || fp.includes('RES-') || (/^R\d+$/.test(des) && !fp.includes('HDR'))) {
    return { kind: 'resistor', label: '电阻' };
  }
  if (typ.includes('电容') || /^C\d{4}\b/.test(fp) || fp.includes('CAP-') || (/^C\d+$/.test(des) && !fp.includes('HDR'))) {
    return { kind: 'capacitor', label: '电容' };
  }
  if (combined.includes('LED') || fp.includes('LED') || /^D\d+$/.test(des)) {
    return { kind: 'led', label: 'LED / 二极管' };
  }
  if (combined.includes('SW-') || combined.includes('KEY') || combined.includes('按键') || /^SW\d+$/.test(des)) {
    return { kind: 'switch', label: '按键开关' };
  }
  if (combined.includes('OSC') || combined.includes('XTAL') || combined.includes('晶振') || /^Y\d+$/.test(des)) {
    return { kind: 'crystal', label: '晶振' };
  }
  if (/(LQFP|QFN|QFP|SOP|SSOP|TSSOP|SOT|BGA|DFN|SOIC|DIP)/.test(fp) || /^U\d+$/.test(des)) {
    return { kind: 'ic', label: '集成电路 (IC)' };
  }
  if (/^J\d+$/.test(des)) {
    return { kind: 'connector', label: '连接器' };
  }
  return { kind: 'other', label: '元器件' };
}

export function formatHeaderSpec(footprint, device, comment) {
  const src = `${device || ''} ${comment || ''} ${footprint || ''}`;
  const pitchMatch = src.match(/(?:_|P)(\d+\.\d+)/i);
  const pitch = pitchMatch ? `${pitchMatch[1]} mm` : '';
  const rcMatch = src.match(/(\d+)\s*[xX×]\s*(\d+)\s*P?/);
  if (rcMatch) {
    return `${rcMatch[1]}×${rcMatch[2]}${pitch ? ` · ${pitch}` : ''} 排针`;
  }
  const pMatch = src.match(/(\d+)\s*P\b/i);
  if (pMatch) {
    return `1×${pMatch[1]}${pitch ? ` · ${pitch}` : ''} 排针`;
  }
  return cleanField(device) || cleanField(comment) || '排针';
}

export function formatValueWithSpace(raw) {
  const s = cleanField(raw);
  if (!s) return '';
  return s.replace(/^(\d+(?:\.\d+)?)\s*(pF|nF|uF|µF|mF|Ω|kΩ|MΩ|R|K|M|V|mV|A|mA|MHz|kHz|Hz)$/i, '$1 $2');
}

/**
 * Estimate physical 2D footprint size (width, height in mm) from footprint string + pin bbox.
 */
export function computePhysicalFootprint(footprint, pins, centerX, centerY, rotationDeg = 0) {
  const fp = (footprint || '').toUpperCase();
  let w = null;
  let h = null;

  // 1. Explicit LS/L/W in EasyEDA footprint names (e.g., LQFP-48_L7.0-W7.0-P0.50-LS9.0-BL)
  const lsMatch = fp.match(/LS(\d+(?:\.\d+)?)/);
  const lwMatch = fp.match(/L(\d+(?:\.\d+)?)-W(\d+(?:\.\d+)?)/);
  const bdMatch = fp.match(/BD(\d+(?:\.\d+)?)/);
  if (lsMatch && lwMatch) {
    const ls = parseFloat(lsMatch[1]);
    const l = parseFloat(lwMatch[1]);
    const wVal = parseFloat(lwMatch[2]);
    // For quad packages (L == W), LS applies to both axes; for dual packages, LS applies to W axis
    if (Math.abs(l - wVal) < 0.5) {
      w = Math.max(l, ls);
      h = Math.max(wVal, ls);
    } else {
      w = Math.max(l, wVal);
      h = Math.max(Math.min(l, wVal), ls);
    }
  } else if (lwMatch) {
    w = parseFloat(lwMatch[1]);
    h = parseFloat(lwMatch[2]);
  } else if (bdMatch) {
    const d = parseFloat(bdMatch[1]);
    w = d;
    h = d;
  } else if (fp.includes('HDR-TH_')) {
    const pMatch = fp.match(/(\d+)P/);
    const pitchMatch = fp.match(/P(\d+(?:\.\d+)?)/);
    const cnt = pMatch ? parseInt(pMatch[1], 10) : Math.max(1, (pins || []).length);
    const pitch = pitchMatch ? parseFloat(pitchMatch[1]) : 2.54;
    w = cnt * pitch;
    h = pitch;
  } else if (fp.includes('0402')) {
    w = 1.2; h = 0.7;
  } else if (fp.includes('0603')) {
    w = 1.8; h = 1.0;
  } else if (fp.includes('0805')) {
    w = 2.4; h = 1.5;
  } else if (fp.includes('1206')) {
    w = 3.5; h = 1.9;
  } else if (fp.includes('TYPE-C')) {
    w = 9.0; h = 7.4;
  }

  // 2. Also incorporate pin extent (+ pad margin) so we never shrink smaller than actual pins
  let pinMinX = Infinity, pinMaxX = -Infinity, pinMinY = Infinity, pinMaxY = -Infinity;
  for (const p of pins || []) {
    if (Number.isFinite(p.x) && Number.isFinite(p.y)) {
      if (p.x < pinMinX) pinMinX = p.x;
      if (p.x > pinMaxX) pinMaxX = p.x;
      if (p.y < pinMinY) pinMinY = p.y;
      if (p.y > pinMaxY) pinMaxY = p.y;
    }
  }

  if (w === null || h === null) {
    if (Number.isFinite(pinMinX)) {
      w = Math.max(2.0, (pinMaxX - pinMinX) + 1.4);
      h = Math.max(2.0, (pinMaxY - pinMinY) + 1.4);
    } else {
      w = 2.4;
      h = 2.4;
    }
  } else if (Number.isFinite(pinMinX)) {
    // Rotate footprint dimensions into board axes if rotated ~90/270 deg
    const rad = ((rotationDeg % 180) * Math.PI) / 180;
    const isVert = Math.abs(Math.sin(rad)) > 0.7;
    const rw = isVert ? h : w;
    const rh = isVert ? w : h;
    const pinW = (pinMaxX - pinMinX) + 0.8;
    const pinH = (pinMaxY - pinMinY) + 0.8;
    const finalW = Math.max(rw, pinW);
    const finalH = Math.max(rh, pinH);
    return {
      cx: centerX,
      cy: centerY,
      w: finalW,
      h: finalH,
      minX: centerX - finalW / 2,
      maxX: centerX + finalW / 2,
      minY: centerY - finalH / 2,
      maxY: centerY + finalH / 2,
    };
  }

  const rad = ((rotationDeg % 180) * Math.PI) / 180;
  const isVert = Math.abs(Math.sin(rad)) > 0.7;
  const finalW = isVert ? h : w;
  const finalH = isVert ? w : h;
  return {
    cx: centerX,
    cy: centerY,
    w: finalW,
    h: finalH,
    minX: centerX - finalW / 2,
    maxX: centerX + finalW / 2,
    minY: centerY - finalH / 2,
    maxY: centerY + finalH / 2,
  };
}

/**
 * Build unified, verified component catalog from BOM, PnP, Nets, and optional verified testPoints.
 */
export function buildComponentCatalog({ bom = [], pnp = [], netsData = null, testPoints = [] } = {}) {
  // 1. Expand BOM merged designators into exact map
  const bomByDes = new Map();
  for (const row of bom || []) {
    const designators = expandDesignators(row.Designator);
    for (const des of designators) {
      const key = des.toUpperCase();
      if (!bomByDes.has(key)) bomByDes.set(key, []);
      bomByDes.get(key).push(row);
    }
  }

  // 2. Index PnP by exact designator
  const pnpByDes = new Map();
  for (const row of pnp || []) {
    const des = cleanField(row.Designator);
    if (des) pnpByDes.set(des.toUpperCase(), row);
  }

  // 3. Index verified test points by exact designator
  const tpByDes = new Map();
  for (const tp of testPoints || []) {
    const des = cleanField(tp.designator);
    if (des) tpByDes.set(des.toUpperCase(), tp);
  }

  // 4. Build net -> endpoints map from netsData
  const netEndpoints = new Map();
  const netComps = netsData?.components || [];
  for (const c of netComps) {
    for (const pin of c.pins || []) {
      const net = cleanField(pin.net);
      if (!net) continue;
      if (!netEndpoints.has(net)) netEndpoints.set(net, []);
      netEndpoints.get(net).push({
        designator: c.designator,
        padNumber: String(pin.padNumber ?? ''),
        x: pin.x,
        y: pin.y,
        side: normalizeSide(pin.layer),
      });
    }
  }
  for (const list of netEndpoints.values()) {
    list.sort((a, b) => {
      const d = a.designator.localeCompare(b.designator, undefined, { numeric: true });
      return d !== 0 ? d : comparePadNumbers(a.padNumber, b.padNumber);
    });
  }

  // 5. Merge all unique designators
  const allKeys = new Set();
  for (const c of netComps) if (c.designator) allKeys.add(c.designator.toUpperCase());
  for (const k of pnpByDes.keys()) allKeys.add(k);

  const netCompByDes = new Map();
  for (const c of netComps) {
    if (c.designator) netCompByDes.set(c.designator.toUpperCase(), c);
  }

  const catalog = new Map();

  for (const key of allKeys) {
    const nc = netCompByDes.get(key) || null;
    const pnpRow = pnpByDes.get(key) || null;
    const bomRows = bomByDes.get(key) || [];
    const bomRow = bomRows[0] || null;
    const designator = nc?.designator || cleanField(pnpRow?.Designator) || key;

    const mpn = cleanField(bomRow?.['Manufacturer Part']);
    const device = cleanField(pnpRow?.Device);
    const bomComment = cleanField(bomRow?.Comment);
    const pnpComment = cleanField(pnpRow?.Comment);
    const bomValue = cleanField(bomRow?.Value);
    const pnpValue = cleanField(pnpRow?.Value);
    const value = bomValue || pnpValue;
    const comment = bomComment || pnpComment;
    const footprint = cleanField(pnpRow?.Footprint) || cleanField(bomRow?.Footprint);
    const manufacturer = cleanField(bomRow?.Manufacturer);
    const supplier = cleanField(bomRow?.Supplier) || cleanField(pnpRow?.Supplier);
    const supplierPart = cleanField(bomRow?.['Supplier Part']);
    const type = cleanField(pnpRow?.Type);
    const smd = cleanField(pnpRow?.SMD);
    const linkInfo = validateHttpUrl(pnpRow?.Datasheet);

    // Track conflicts if any
    const conflicts = [];
    if (bomValue && pnpValue && bomValue !== pnpValue) {
      conflicts.push(`Value 冲突：BOM="${bomValue}" vs PnP="${pnpValue}"`);
    }
    if (bomRow?.Footprint && pnpRow?.Footprint && cleanField(bomRow.Footprint) !== cleanField(pnpRow.Footprint)) {
      conflicts.push(`封装冲突：BOM="${cleanField(bomRow.Footprint)}" vs PnP="${cleanField(pnpRow.Footprint)}"`);
    }
    if (bomRows.length > 1) {
      conflicts.push(`BOM 中存在 ${bomRows.length} 条重复位号记录`);
    }

    const category = classifyComponent({ designator, footprint, device, comment, type, mpn });

    // Primary spec rule from ANTIGRAVITY-3D.md
    let primarySpec = '';
    if (category.kind === 'resistor' || category.kind === 'capacitor') {
      primarySpec = formatValueWithSpace(value || comment) || mpn || device || '未提供';
    } else if (category.kind === 'header') {
      primarySpec = formatHeaderSpec(footprint, device, comment);
    } else if (category.kind === 'testpoint') {
      primarySpec = cleanField(comment) || cleanField(device) || '测试点';
    } else {
      primarySpec = mpn || device || formatValueWithSpace(value) || comment || '未提供';
    }

    // Center coordinates: PnP Mid X/Y preferred, fallback to netsData component x/y
    const pnpX = parseMm(pnpRow?.['Mid X']);
    const pnpY = parseMm(pnpRow?.['Mid Y']);
    const x = pnpX !== null ? pnpX : (nc?.x ?? 0);
    const y = pnpY !== null ? pnpY : (nc?.y ?? 0);
    const padCenterX = parseMm(pnpRow?.['Pad X']);
    const padCenterY = parseMm(pnpRow?.['Pad Y']);
    const rotation = parseFloat(pnpRow?.Rotation ?? nc?.rotation ?? 0) || 0;
    const side = pnpRow?.Layer ? normalizeSide(pnpRow.Layer) : normalizeSide(nc?.layer);

    const pins = (nc?.pins || [])
      .map((p) => ({
        padNumber: String(p.padNumber ?? ''),
        net: cleanField(p.net),
        x: p.x,
        y: p.y,
        side: normalizeSide(p.layer),
      }))
      .sort((a, b) => comparePadNumbers(a.padNumber, b.padNumber));

    const pinCount = pins.length || parseInt(pnpRow?.Pins || '0', 10) || 0;
    const nets = Array.from(new Set(pins.map((p) => p.net).filter(Boolean)));

    // Only attach testPoint expectation if verified by server (project + designator + net matched)
    let testPoint = null;
    const tpCandidate = tpByDes.get(key);
    if (tpCandidate) {
      const tpNet = cleanField(tpCandidate.net);
      if (!tpNet || nets.includes(tpNet)) {
        testPoint = {
          net: tpNet || nets[0] || '',
          condition: cleanField(tpCandidate.condition),
          expected: cleanField(tpCandidate.expected),
          version: cleanField(tpCandidate.version),
          measured: null, // Never fabricate measured value from static expectation
        };
      }
    }

    const physicalBox = computePhysicalFootprint(footprint, pins, x, y, rotation);

    catalog.set(key, {
      designator,
      category,
      primarySpec,
      mpn: mpn || '',
      device: device || '',
      value: formatValueWithSpace(value) || '',
      comment: comment || '',
      footprint: footprint || '未提供',
      shortFootprint: shortenFootprint(footprint),
      manufacturer: manufacturer || '',
      supplier: supplier || '',
      supplierPart: supplierPart || '',
      type: type || '',
      smd: smd || '',
      linkInfo,
      conflicts,
      x,
      y,
      padCenterX,
      padCenterY,
      rotation,
      side,
      sideText: sideLabel(side),
      pinCount,
      pins,
      nets,
      testPoint,
      physicalBox,
    });
  }

  return { catalog, netEndpoints };
}

/**
 * Strict 3D component hit-testing without unconditional 6mm nearest-center snapping.
 * Returns { status: 'hit' | 'ambiguous' | 'none', component, candidates }.
 */
export function pickComponentAtPoint(catalog, localX, localY, localZ = 0) {
  if (!catalog || catalog.size === 0) {
    return { status: 'none', component: null, candidates: [] };
  }
  const hitSide = localZ < -1.0 ? 'B' : 'T';
  const matches = [];

  for (const comp of catalog.values()) {
    if (comp.side !== hitSide) continue;
    const box = comp.physicalBox;
    // Small tolerance (0.35mm) only for tiny SMDs; never jump across empty space
    const padTol = Math.max(box.w, box.h) < 3.0 ? 0.35 : 0.25;
    if (
      localX >= box.minX - padTol &&
      localX <= box.maxX + padTol &&
      localY >= box.minY - padTol &&
      localY <= box.maxY + padTol
    ) {
      const dist = Math.hypot(localX - comp.x, localY - comp.y);
      const area = Math.max(0.5, box.w * box.h);
      const insideStrict =
        localX >= box.minX && localX <= box.maxX && localY >= box.minY && localY <= box.maxY;
      matches.push({ comp, dist, area, insideStrict });
    }
  }

  if (matches.length === 0) {
    return { status: 'none', component: null, candidates: [] };
  }
  if (matches.length === 1) {
    return { status: 'hit', component: matches[0].comp, candidates: [matches[0].comp] };
  }

  // Prefer strict interior hits over tolerance-edge hits
  const strictMatches = matches.filter((m) => m.insideStrict);
  if (strictMatches.length === 1) {
    return { status: 'hit', component: strictMatches[0].comp, candidates: [strictMatches[0].comp] };
  }

  const pool = strictMatches.length > 0 ? strictMatches : matches;
  pool.sort((a, b) => a.dist - b.dist || a.area - b.area);

  // If the top match is clearly closer to its center than the runner-up (e.g. small pad inside/next to body), pick it; otherwise report ambiguous
  if (pool[0].dist * 1.6 < pool[1].dist && pool[0].area <= pool[1].area * 1.5) {
    return { status: 'hit', component: pool[0].comp, candidates: pool.map((m) => m.comp) };
  }

  return {
    status: 'ambiguous',
    component: null,
    candidates: pool.map((m) => m.comp),
  };
}

/**
 * Summarize a single net's actual layer geometry (Top vs Bottom tracks, vias, endpoints, bounding box).
 */
export function buildNetSummary(netsData, netEndpoints, netName) {
  const target = cleanField(netName);
  if (!target) return null;

  const endpoints = (netEndpoints?.get(target) || []).map((ep) => ({ ...ep }));
  const topTracks = [];
  const bottomTracks = [];
  const otherTracks = [];
  const vias = [];

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const expand = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  for (const t of netsData?.tracks || []) {
    if (cleanField(t.net) !== target) continue;
    if (t.layer === 1) topTracks.push(t);
    else if (t.layer === 2) bottomTracks.push(t);
    else otherTracks.push(t);
    expand(t.x1, t.y1);
    expand(t.x2, t.y2);
  }

  for (const v of netsData?.vias || []) {
    if (cleanField(v.net) !== target) continue;
    vias.push({ x: v.x, y: v.y, d: v.d || 0.6 });
    expand(v.x, v.y);
  }

  for (const ep of endpoints) {
    expand(ep.x, ep.y);
  }

  const hasBounds = Number.isFinite(minX) && Number.isFinite(maxX) && Number.isFinite(minY) && Number.isFinite(maxY);
  const bounds = hasBounds
    ? {
        minX,
        maxX,
        minY,
        maxY,
        cx: (minX + maxX) / 2,
        cy: (minY + maxY) / 2,
        spanX: Math.max(1, maxX - minX),
        spanY: Math.max(1, maxY - minY),
      }
    : null;

  return {
    net: target,
    totalTrackCount: topTracks.length + bottomTracks.length + otherTracks.length,
    topTrackCount: topTracks.length,
    bottomTrackCount: bottomTracks.length,
    otherTrackCount: otherTracks.length,
    hasBottomTraces: bottomTracks.length > 0,
    viaCount: vias.length,
    vias,
    endpoints,
    bounds,
  };
}

const KEY_NET_PRIORITY = [
  'RST', 'EN', 'V', 'VIN', 'VS', 'USB', 'TX', 'RX', 'BRX',
  'SDA', 'SCL', 'DIO', 'CLK', 'HSE_IN', 'HSE_OUT', 'KEY',
  'RED', 'GREEN', 'BLUE', 'LR0', 'LR', 'G',
];

function keyNetRank(net) {
  const idx = KEY_NET_PRIORITY.indexOf(String(net || '').toUpperCase());
  return idx >= 0 ? idx : 100;
}

/**
 * Compute prioritized key nets and directly same-net jumpable test points for a component.
 * Purely netlist-derived, works across any board project.
 */
export function getKeyNetsAndTestPoints(comp, netEndpoints, catalog) {
  if (!comp) return { keyNets: [], directTestPoints: [] };

  const keyNets = [...(comp.nets || [])].sort((a, b) => {
    const r = keyNetRank(a) - keyNetRank(b);
    return r !== 0 ? r : a.localeCompare(b);
  });

  const seenTp = new Set();
  const directTestPoints = [];
  for (const net of keyNets) {
    for (const ep of netEndpoints?.get(net) || []) {
      if (ep.designator === comp.designator) continue;
      const peerComp = catalog?.get(ep.designator.toUpperCase());
      const isTp = peerComp?.category?.kind === 'testpoint' || /^TP\d+$/i.test(ep.designator);
      if (!isTp) continue;
      const dedupKey = `${ep.designator}:${net}`;
      if (seenTp.has(dedupKey)) continue;
      seenTp.add(dedupKey);
      directTestPoints.push({
        designator: ep.designator,
        padNumber: ep.padNumber,
        net,
        expected: peerComp?.testPoint?.expected || '',
        relation: 'direct_same_net',
      });
    }
  }

  directTestPoints.sort((a, b) => {
    const r = keyNetRank(a.net) - keyNetRank(b.net);
    if (r !== 0) return r;
    return a.designator.localeCompare(b.designator, undefined, { numeric: true });
  });

  return { keyNets, directTestPoints };
}

/**
 * Engineering role & troubleshooting notes strictly gated by project identity (hackflows V0.6 only).
 * Clearly separates netlist-verified direct facts from board-doc notes, and never concludes faults.
 */
export function getBoardEngineeringNote(comp, { projectName = '', netEndpoints = null } = {}) {
  if (!comp) return null;
  if (String(projectName || '').trim().toLowerCase() !== 'hackflows') {
    return null;
  }

  const des = comp.designator.toUpperCase();
  const hasNet = (n) => (comp.nets || []).includes(n);
  const netPeerList = (n) =>
    (netEndpoints?.get(n) || [])
      .filter((e) => e.designator.toUpperCase() !== des)
      .map((e) => `${e.designator}.${e.padNumber}`);

  if (des === 'U1' && hasNet('RST')) {
    const rstPeers = netPeerList('RST');
    return {
      source: '评审说明.md · pcb_1_PCB1_nets.json',
      items: [
        {
          kind: 'direct_same_net',
          label: '直接同网',
          text: `第 7 脚直连复位网络 RST（同网端点：${rstPeers.join('、')}）。`,
        },
        {
          kind: 'board_doc',
          label: '工程文档',
          text: '主控 STM32F103C8T6，外部时钟 8 MHz（Y1/HSE），PA9/10 为串口，PB6/7 为 I²C，PA0 按键低有效。',
        },
      ],
    };
  }

  if (des === 'TP4' && hasNet('RST')) {
    const rstPeers = netPeerList('RST');
    return {
      source: '评审说明.md · 测点.csv · pcb_1_PCB1_nets.json',
      items: [
        {
          kind: 'direct_same_net',
          label: '直接同网',
          text: `1 脚直连 RST 网络（同网：${rstPeers.join('、')}）。`,
        },
        {
          kind: 'board_doc',
          label: '工程文档',
          text: '正常档（F1/F2 开路、F3–F9 闭合）USB 供电相对 GND 设计预期约 3.3 V；仅作设计预期，不能凭静态网络断定 F2 故障，须结合实测读数确认。',
        },
      ],
    };
  }

  if (des === 'F2' && hasNet('RST') && hasNet('G')) {
    return {
      source: '评审说明.md · pcb_1_PCB1_nets.json',
      items: [
        {
          kind: 'direct_same_net',
          label: '直接同网',
          text: '1×2 2.54 mm 排针（非保险丝）：1 脚直连 RST，2 脚直连地网络 G。',
        },
        {
          kind: 'board_doc',
          label: '工程文档',
          text: '正常档需保持开路；闭合跳线帽会将 RST 拉低至 G（F2 复位故障注入点）。是否处于故障状态需以实物跳线与实测为准，不能仅由静态连接判定。',
        },
      ],
    };
  }

  if (des === 'R4' && hasNet('RST') && hasNet('V')) {
    return {
      source: '评审说明.md · pcb_1_PCB1_nets.json',
      items: [
        {
          kind: 'direct_same_net',
          label: '直接同网',
          text: '10 kΩ 电阻，1 脚直连 3.3 V 电源网络 V，2 脚直连复位网络 RST（复位上拉路径）。',
        },
      ],
    };
  }

  if (des === 'C7' && hasNet('RST') && hasNet('G')) {
    return {
      source: '评审说明.md · pcb_1_PCB1_nets.json',
      items: [
        {
          kind: 'direct_same_net',
          label: '直接同网',
          text: '100 nF 电容，1 脚直连复位网络 RST，2 脚直连地网络 G（复位去耦/滤波路径）。',
        },
      ],
    };
  }

  if (des === 'J2' && hasNet('RST')) {
    return {
      source: '评审说明.md · pcb_1_PCB1_nets.json',
      items: [
        {
          kind: 'direct_same_net',
          label: '直接同网',
          text: '1×5 调试排针：1 脚 VREF（经 R11 1 kΩ）、2 脚 DIO、3 脚 CLK、4 脚直连 RST、5 脚 G。',
        },
        {
          kind: 'board_doc',
          label: '工程文档',
          text: 'SWDIO/SWCLK/NRST 直连 MCU，做电源/复位残压测试前需先断开外部调试器。',
        },
      ],
    };
  }

  return null;
}

/**
 * Pure classification for OBJ material / sub-layer groups to separate silkscreen, copper surface, FR4, and 3D component parts.
 * Never classifies 3D white ceramic/LED components as board soldermask.
 */
export function classifyBoardMaterialPart({
  colorLum = 0.5,
  specLum = 0.2,
  isNeutral = false,
  isWhite = false,
  spanX = 0,
  minZ = 0,
  maxZ = 0,
  zPlane = null,
}) {
  const isBoardSpan = spanX > 40;
  if (isBoardSpan && zPlane !== null) {
    if (Math.abs(zPlane - 0.0) <= 0.015) return 'top_silkscreen';
    if (Math.abs(zPlane - -0.05) <= 0.015) return 'top_copper_surface';
    if (Math.abs(zPlane - -1.75) <= 0.025) return 'bottom_copper_surface';
    if (minZ <= -1.4 && maxZ <= 0.02) return 'fr4_substrate';
  }
  if (isBoardSpan && minZ >= -0.09 && maxZ <= 0.04) {
    return 'top_copper_surface';
  }
  if (isBoardSpan && minZ <= -1.4 && maxZ <= 0.05) {
    return 'fr4_substrate';
  }
  if (specLum < 0.18 || colorLum < 0.28) {
    return 'component_matte_plastic';
  }
  if (isWhite && specLum <= 0.78) {
    return 'component_white_ceramic';
  }
  if (specLum >= 0.32 && (!isNeutral || colorLum > 0.55)) {
    return 'component_metal';
  }
  return 'component_default';
}

/**
 * Loop-free workbench selection & meter sync controller (shared by console.js and Node tests).
 * Guarantees tab switching never restarts meter stream and non-hackflows projects never reuse old test point expectations.
 */
export function createWorkbenchSyncController({ testPointIds = [], referenceProject = 'hackflows' } = {}) {
  const tpSet = new Set((testPointIds || []).map((id) => String(id).toUpperCase()));
  const refProj = String(referenceProject || '').trim().toLowerCase();

  const state = {
    projectId: '',
    projectName: '',
    designator: null,
    selectedPad: null,
    activeNet: null,
    meterTarget: '',
    activeTab: 'component',
    lastEventSeq: 0,
  };

  function isReferenceProject() {
    const p = (state.projectName || state.projectId || '').trim().toLowerCase();
    return Boolean(refProj) && p === refProj;
  }

  function applyViewerEvent(detail = {}) {
    const seq = Number(detail.eventId || 0);
    if (seq > 0 && seq <= state.lastEventSeq) {
      return { changed: false, meterTargetChanged: false, state: { ...state } };
    }
    if (seq > 0) state.lastEventSeq = seq;

    const prevTarget = state.meterTarget;
    const prevKey = `${state.projectId}|${state.designator}|${state.selectedPad}|${state.activeNet}`;

    state.projectId = detail.projectId ?? state.projectId;
    state.projectName = detail.projectName ?? state.projectName;

    if (detail.source === 'project-reset') {
      state.designator = null;
      state.selectedPad = null;
      state.activeNet = null;
      state.meterTarget = '';
    } else {
      state.designator = detail.designator || null;
      state.selectedPad = detail.selectedPad || null;
      state.activeNet = detail.activeNet || null;

      const upper = state.designator ? state.designator.toUpperCase() : '';
      if (isReferenceProject() && upper && tpSet.has(upper)) {
        state.meterTarget = upper;
      } else {
        state.meterTarget = '';
      }
    }

    const nextKey = `${state.projectId}|${state.designator}|${state.selectedPad}|${state.activeNet}`;
    return {
      changed: nextKey !== prevKey || prevTarget !== state.meterTarget,
      meterTargetChanged: prevTarget !== state.meterTarget,
      resetMeterStream: false,
      state: { ...state },
    };
  }

  function requestMeterTarget(rawId) {
    const nextId = String(rawId || '').trim().toUpperCase();
    if (!isReferenceProject()) {
      state.meterTarget = '';
      return {
        action: 'blocked_project',
        designator: null,
        message: '当前工程非 Hackflows V0.6，测点参考已禁用，不得沿用旧板预期。',
        state: { ...state },
      };
    }
    if (!nextId) {
      const hadSelection = Boolean(state.designator || state.meterTarget);
      state.meterTarget = '';
      state.designator = null;
      state.selectedPad = null;
      state.activeNet = null;
      return {
        action: hadSelection ? 'clear' : 'noop',
        designator: null,
        state: { ...state },
      };
    }
    if (!tpSet.has(nextId)) {
      return {
        action: 'invalid_tp',
        designator: null,
        message: `未知测点：${nextId}`,
        state: { ...state },
      };
    }
    // Loop prevention: if viewer already has this exact test point selected and meterTarget matches, avoid redundant command
    if (state.meterTarget === nextId && state.designator?.toUpperCase() === nextId) {
      return { action: 'noop', designator: nextId, state: { ...state } };
    }
    state.meterTarget = nextId;
    state.designator = nextId;
    state.selectedPad = '1';
    return {
      action: 'select',
      designator: nextId,
      state: { ...state },
    };
  }

  function setDrawerTab(tabId) {
    const valid = ['component', 'testpoint', 'history'];
    if (valid.includes(tabId)) {
      state.activeTab = tabId;
    }
    return { activeTab: state.activeTab, resetMeterStream: false };
  }

  return {
    getState: () => ({ ...state }),
    isReferenceProject,
    applyViewerEvent,
    requestMeterTarget,
    setDrawerTab,
  };
}
