// Runs inside EasyEDA Pro editor command space via `lceda-pro invoke`
const args = (typeof __CLI__ !== 'undefined' && __CLI__.args) ? __CLI__.args : {};
const outDir = String(args.outDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
if (!outDir) {
  throw new Error('Missing args.outDir');
}

const includeStep = Boolean(args.includeStep);
const includeIbom = Boolean(args.includeIbom);

const dirExists = await eda.sys_FileSystem.existsPathInFileSystem(outDir);
if (!dirExists) {
  await eda.sys_FileSystem.createDirectoryInFileSystem(outDir);
}

if (args.projectUuid) {
  await eda.dmt_Project.openProject(args.projectUuid);
}
await eda.dmt_Project.waitForReady(30000).catch(() => false);

const projectInfo = await eda.dmt_Project.getCurrentProjectInfo();
if (!projectInfo) {
  throw new Error('No project loaded in EasyEDA Pro session');
}

const manifest = {
  exportedAt: new Date().toISOString(),
  project: {
    name: projectInfo.friendlyName || projectInfo.name || 'project',
    uuid: projectInfo.uuid || null,
  },
  schematics: [],
  pcbs: [],
  models3d: [],
  files: [],
  errors: [],
};

async function saveOutput(fileObj, targetName) {
  if (!fileObj) return null;
  const finalName = targetName || fileObj.name || 'output.bin';
  const targetPath = `${outDir}/${finalName}`;
  const ok = await eda.sys_FileSystem.saveFileToFileSystem(targetPath, fileObj);
  if (!ok) {
    throw new Error(`saveFileToFileSystem failed for ${targetPath}`);
  }
  const info = {
    name: finalName,
    originalName: fileObj.name || finalName,
    size: fileObj.size || 0,
    type: fileObj.type || '',
    path: targetPath,
  };
  manifest.files.push(info);
  return info;
}

// 1. Export Schematics
const schPages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()) || [];
for (let i = 0; i < schPages.length; i++) {
  const page = schPages[i];
  const safeBase = `sch_${i + 1}_${(page.name || 'page').replace(/[\\/:*?"<>|]/g, '_')}`;
  const entry = {
    index: i,
    name: page.name || `Page ${i + 1}`,
    uuid: page.uuid,
    svg: null,
    png: null,
    pdf: null,
  };
  try {
    const tabId = await eda.dmt_EditorControl.openDocument(page.uuid);
    if (tabId) {
      await eda.dmt_EditorControl.waitForDocumentReady(tabId, 30000);
    }

    try {
      const svgFile = await eda.sch_ManufactureData.getSvgFile(safeBase);
      if (svgFile) {
        const isZip = (svgFile.name || '').toLowerCase().endsWith('.zip') || svgFile.type === 'application/zip';
        entry.svg = await saveOutput(svgFile, `${safeBase}${isZip ? '.zip' : '.svg'}`);
      }
    } catch (e) {
      manifest.errors.push(`SCH SVG (${page.name}): ${e?.message || String(e)}`);
    }

    try {
      const pngFile = await eda.sch_ManufactureData.getPngFile(safeBase);
      if (pngFile) {
        const isZip = (pngFile.name || '').toLowerCase().endsWith('.zip') || pngFile.type === 'application/zip';
        entry.png = await saveOutput(pngFile, `${safeBase}${isZip ? '.zip' : '.png'}`);
      }
    } catch (e) {
      manifest.errors.push(`SCH PNG (${page.name}): ${e?.message || String(e)}`);
    }

    try {
      const pdfFile = await eda.sch_ManufactureData.getExportDocumentFile(
        safeBase,
        'PDF',
        undefined,
        'Current Schematic Page'
      );
      if (pdfFile) {
        const isZip = (pdfFile.name || '').toLowerCase().endsWith('.zip') || pdfFile.type === 'application/zip';
        entry.pdf = await saveOutput(pdfFile, `${safeBase}${isZip ? '.zip' : '.pdf'}`);
      }
    } catch (e) {
      manifest.errors.push(`SCH PDF (${page.name}): ${e?.message || String(e)}`);
    }
  } catch (e) {
    manifest.errors.push(`SCH open (${page.name}): ${e?.message || String(e)}`);
  }
  manifest.schematics.push(entry);
}

// 2. Export PCBs & 3D Models
const pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || [];
for (let i = 0; i < pcbs.length; i++) {
  const pcb = pcbs[i];
  const safeBase = `pcb_${i + 1}_${(pcb.name || 'board').replace(/[\\/:*?"<>|]/g, '_')}`;
  const pcbEntry = {
    index: i,
    name: pcb.name || `PCB ${i + 1}`,
    uuid: pcb.uuid,
    ibom: null,
    gerber: null,
    pdf: null,
    bomCsv: null,
    pnpCsv: null,
    pcbInfo: null,
    netsJson: null,
    model3dObj: null,
    model3dStep: null,
  };

  try {
    const tabId = await eda.dmt_EditorControl.openDocument(pcb.uuid);
    if (tabId) {
      await eda.dmt_EditorControl.waitForDocumentReady(tabId, 30000);
    }

    if (includeIbom) {
      try {
        const ibomFile = await eda.pcb_ManufactureData.getInteractiveBomFile(`${safeBase}_ibom`);
        if (ibomFile) {
          const isZip = (ibomFile.name || '').toLowerCase().endsWith('.zip') || ibomFile.type === 'application/zip';
          pcbEntry.ibom = await saveOutput(ibomFile, `${safeBase}_ibom${isZip ? '.zip' : '.html'}`);
        }
      } catch (e) {
        manifest.errors.push(`PCB iBOM (${pcb.name}): ${e?.message || String(e)}`);
      }
    }

    try {
      const gerberFile = await eda.pcb_ManufactureData.getGerberFile(`${safeBase}_gerber`);
      if (gerberFile) {
        pcbEntry.gerber = await saveOutput(gerberFile, `${safeBase}_gerber.zip`);
      }
    } catch (e) {
      manifest.errors.push(`PCB Gerber (${pcb.name}): ${e?.message || String(e)}`);
    }

    try {
      const pdfFile = await eda.pcb_ManufactureData.getPdfFile(`${safeBase}_pcb`);
      if (pdfFile) {
        const isZip = (pdfFile.name || '').toLowerCase().endsWith('.zip') || pdfFile.type === 'application/zip';
        pcbEntry.pdf = await saveOutput(pdfFile, `${safeBase}_pcb${isZip ? '.zip' : '.pdf'}`);
      }
    } catch (e) {
      manifest.errors.push(`PCB PDF (${pcb.name}): ${e?.message || String(e)}`);
    }

    try {
      const bomFile = await eda.pcb_ManufactureData.getBomFile(`${safeBase}_bom`, 'csv');
      if (bomFile) {
        pcbEntry.bomCsv = await saveOutput(bomFile, `${safeBase}_bom.csv`);
      }
    } catch (e) {
      manifest.errors.push(`PCB BOM (${pcb.name}): ${e?.message || String(e)}`);
    }

    try {
      const pnpFile = await eda.pcb_ManufactureData.getPickAndPlaceFile(`${safeBase}_pnp`, 'csv', 'mm');
      if (pnpFile) {
        pcbEntry.pnpCsv = await saveOutput(pnpFile, `${safeBase}_pnp.csv`);
      }
    } catch (e) {
      manifest.errors.push(`PCB PnP (${pcb.name}): ${e?.message || String(e)}`);
    }

    try {
      const infoFile = await eda.pcb_ManufactureData.getPcbInfoFile(`${safeBase}_info`);
      if (infoFile) {
        const ext = (infoFile.name || '').includes('.') ? '.' + infoFile.name.split('.').pop() : '.json';
        pcbEntry.pcbInfo = await saveOutput(infoFile, `${safeBase}_info${ext}`);
      }
    } catch (e) {
      manifest.errors.push(`PCB Info (${pcb.name}): ${e?.message || String(e)}`);
    }

    // Export PCB Nets, Pins, Tracks & Vias for 3D interactive connection viewer
    try {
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
        if (netSet.size === 0 && c.getState_Pads) {
          try {
            for (const pi of (c.getState_Pads() || [])) {
              if (pi?.net) netSet.add(String(pi.net).trim());
            }
          } catch {}
        }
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
        tracks.push({
          net,
          layer: l.getState_Layer?.(),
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
      const netsBlob = new Blob([JSON.stringify({
        pcbName: pcb.name,
        units: 'mm',
        componentCount: components.length,
        trackCount: tracks.length,
        viaCount: vias.length,
        components,
        tracks,
        vias,
      })], { type: 'application/json' });
      pcbEntry.netsJson = await saveOutput(netsBlob, `${safeBase}_nets.json`);
    } catch (e) {
      manifest.errors.push(`PCB Nets (${pcb.name}): ${e?.message || String(e)}`);
    }

    // 3D OBJ (for Three.js browser rendering)
    try {
      const objFile = await eda.pcb_ManufactureData.get3DFile(
        `${safeBase}_3d_obj`,
        'obj',
        ['Component Model', 'Via', 'Silkscreen', 'Wire In Signal Layer'],
        'Outfit',
        true
      );
      if (objFile) {
        const isZip = (objFile.name || '').toLowerCase().endsWith('.zip') || objFile.type === 'application/zip';
        pcbEntry.model3dObj = await saveOutput(objFile, `${safeBase}_3d_obj${isZip ? '.zip' : '.obj'}`);
        manifest.models3d.push({ pcbName: pcb.name, format: 'obj', file: pcbEntry.model3dObj });
      }
    } catch (e) {
      manifest.errors.push(`PCB 3D OBJ (${pcb.name}): ${e?.message || String(e)}`);
    }

    if (includeStep) {
      try {
        const stepFile = await eda.pcb_ManufactureData.get3DFile(
          `${safeBase}_3d_step`,
          'step',
          ['Component Model'],
          'Outfit',
          true
        );
        if (stepFile) {
          const isZip = (stepFile.name || '').toLowerCase().endsWith('.zip') || stepFile.type === 'application/zip';
          pcbEntry.model3dStep = await saveOutput(stepFile, `${safeBase}_3d${isZip ? '.zip' : '.step'}`);
          manifest.models3d.push({ pcbName: pcb.name, format: 'step', file: pcbEntry.model3dStep });
        }
      } catch (e) {
        manifest.errors.push(`PCB 3D STEP (${pcb.name}): ${e?.message || String(e)}`);
      }
    }
  } catch (e) {
    manifest.errors.push(`PCB open (${pcb.name}): ${e?.message || String(e)}`);
  }

  manifest.pcbs.push(pcbEntry);
}

const manifestBlob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' });
await saveOutput(manifestBlob, 'manifest.json');

return manifest;
