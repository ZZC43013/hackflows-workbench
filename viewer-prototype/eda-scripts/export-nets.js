// Export PCB component pins, nets, copper tracks, and vias for 3D interactive net highlighting
const args = (typeof __CLI__ !== 'undefined' && __CLI__.args) ? __CLI__.args : {};
const outDir = String(args.outDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
const fileName = String(args.fileName || 'pcb_1_PCB1_nets.json');
if (!outDir) throw new Error('Missing args.outDir');

await eda.dmt_Project.waitForReady(30000).catch(() => false);
let pcbs = [];
for (let attempt = 0; attempt < 40; attempt++) {
  pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || [];
  if (pcbs.length > 0) break;
  await new Promise((r) => setTimeout(r, 300));
}
if (pcbs.length === 0) throw new Error('No PCB found in project');

const pcb = pcbs[0];
const tabId = await eda.dmt_EditorControl.openDocument(pcb.uuid);
if (tabId) {
  await eda.dmt_EditorControl.waitForDocumentReady(tabId, 30000);
}

const MIL_TO_MM = 0.0254;
const round3 = (n) => Math.round(n * 1000) / 1000;

const rawComps = (await eda.pcb_PrimitiveComponent.getAll()) || [];
const components = [];

for (const c of rawComps) {
  const pid = c.getState_PrimitiveId?.() || '';
  const designator = c.getState_Designator?.() || '';
  const name = c.getState_Name?.() || '';
  const x = Number(c.getState_X?.() || 0) * MIL_TO_MM;
  const y = Number(c.getState_Y?.() || 0) * MIL_TO_MM;
  const layer = c.getState_Layer?.();
  const rotation = Number(c.getState_Rotation?.() || 0);

  let pins = [];
  try {
    const rawPins = (await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(pid)) || [];
    pins = rawPins.map((p) => ({
      padNumber: String(p.getState_PadNumber?.() ?? ''),
      net: String(p.getState_Net?.() ?? '').trim(),
      x: round3(Number(p.getState_X?.() || 0) * MIL_TO_MM),
      y: round3(Number(p.getState_Y?.() || 0) * MIL_TO_MM),
      layer: p.getState_Layer?.(),
    }));
  } catch {}

  const netSet = new Set(pins.map((p) => p.net).filter(Boolean));
  // Fallback to getState_Pads if getAllPinsByPrimitiveId returned empty
  if (netSet.size === 0 && c.getState_Pads) {
    try {
      const padInfos = c.getState_Pads() || [];
      for (const pi of padInfos) {
        if (pi?.net) netSet.add(String(pi.net).trim());
      }
    } catch {}
  }

  // Compute component pin bbox in mm
  let minX = x, maxX = x, minY = y, maxY = y;
  for (const p of pins) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  components.push({
    designator,
    name,
    x: round3(x),
    y: round3(y),
    layer,
    rotation,
    bbox: { minX: round3(minX), maxX: round3(maxX), minY: round3(minY), maxY: round3(maxY) },
    nets: Array.from(netSet),
    pins,
  });
}

const rawLines = (await eda.pcb_PrimitiveLine.getAll()) || [];
const tracks = [];
for (const l of rawLines) {
  const net = String(l.getState_Net?.() ?? '').trim();
  if (!net) continue;
  const layer = l.getState_Layer?.();
  tracks.push({
    net,
    layer,
    x1: round3(Number(l.getState_StartX?.() || 0) * MIL_TO_MM),
    y1: round3(Number(l.getState_StartY?.() || 0) * MIL_TO_MM),
    x2: round3(Number(l.getState_EndX?.() || 0) * MIL_TO_MM),
    y2: round3(Number(l.getState_EndY?.() || 0) * MIL_TO_MM),
    w: round3(Number(l.getState_LineWidth?.() || 10) * MIL_TO_MM),
  });
}

const rawVias = (await eda.pcb_PrimitiveVia.getAll()) || [];
const vias = [];
for (const v of rawVias) {
  const net = String(v.getState_Net?.() ?? '').trim();
  if (!net) continue;
  vias.push({
    net,
    x: round3(Number(v.getState_X?.() || 0) * MIL_TO_MM),
    y: round3(Number(v.getState_Y?.() || 0) * MIL_TO_MM),
    d: round3(Number(v.getState_Diameter?.() || 24) * MIL_TO_MM),
  });
}

const payload = {
  pcbName: pcb.name,
  units: 'mm',
  componentCount: components.length,
  trackCount: tracks.length,
  viaCount: vias.length,
  components,
  tracks,
  vias,
};

const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
const ok = await eda.sys_FileSystem.saveFileToFileSystem(`${outDir}/${fileName}`, blob);
if (!ok) throw new Error(`Failed to save ${outDir}/${fileName}`);

return {
  saved: `${outDir}/${fileName}`,
  componentCount: components.length,
  trackCount: tracks.length,
  viaCount: vias.length,
  sampleComp: components[0],
  sampleTrack: tracks[0],
};
