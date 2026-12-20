import {probePoints,probePins} from './probe-points.mjs';
import { loadReferenceLayers, buildReferenceMeshes } from './reference-material.js';
import { makeSelectionPass } from './selection-pass.js';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  buildComponentCatalog,
  pickComponentAtPoint,
  buildNetSummary,
  classifyBoardMaterialPart,
} from './component-model.js';
import { renderInspectorContent, getNetColor } from './inspector-ui.js';

const IS_EMBEDDED =
  new URLSearchParams(window.location.search).get('embed') === '1' ||
  window.self !== window.top;
if (IS_EMBEDDED) {
  document.body.classList.add('embedded');
  const elysiaLink = document.createElement('link');
  elysiaLink.rel = 'stylesheet';
  elysiaLink.href = '/elysia-viewer.css';
  document.head.appendChild(elysiaLink);
}

const state = {
  bundle: null,
  activeTab: '3d',
  eventSeq: 0,
  // 3D
  three: null,
  modelGroup: null,
  connectionsGroup: null,
  boardLayerMaterials: new Map(), // role -> { material, originalColor }
  materialMode: 'original', // reference | original | dark-mask-assist
  netsData: null,
  catalog: new Map(),
  netEndpoints: new Map(),
  selected3dComp: null,
  highlighted3dRefs: [],
  highlighted3dComps: [],
  selectedPad3d: null,
  activeNet3d: null, // null = component-only highlight; string = single net highlight
  ambiguousCandidates: [],
  showFlylines3d: false,
  xray3d: false,
  modelCenter: new THREE.Vector3(),
  modelRadius: 50,
  modelLoaded: false,
  wireframe: false,
  autoRotate: false,
  darkBg3d: true,
  pickedMesh: null,
  // Schematic
  schScale: 1,
  schTx: 0,
  schTy: 0,
  // PCB
  pcbComponents: [],
  pcbLayerFilter: 'T',
  pcbShowOverlay: true,
  pcbSelected: null,
  pcbCam: { scale: 6, ox: 40, oy: 40 },
  pcbBoardSize: { w: 100, h: 80 },
  pcbGerberTopImg: null,
  pcbGerberBottomImg: null,
  pcbGerberMeta: null,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

// ---------------- Tabs ----------------
function switchTab(tabId) {
  state.activeTab = tabId;
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tabId));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${tabId}`));
  if (tabId === '3d' && state.three) {
    requestAnimationFrame(() => resizeThree());
  } else if (tabId === 'pcb') {
    requestAnimationFrame(() => fitPcb());
  } else if (tabId === 'sch') {
    requestAnimationFrame(() => fitSchematic());
  }
  window.dispatchEvent(new CustomEvent('hackflows:tab-change', { detail: { tabId } }));
}

$$('.tab').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// ---------------- Projects & Export ----------------
async function refreshProjects(selectId) {
  const res = await fetch('/api/projects');
  const data = await res.json();

  const projSel = $('#projectSelect');
  projSel.innerHTML = '';
  for (const p of data.sourceProjects) {
    const opt = document.createElement('option');
    opt.value = p.path;
    opt.textContent = p.name;
    projSel.appendChild(opt);
  }

  const bundleSel = $('#bundleSelect');
  bundleSel.innerHTML = '';
  for (const b of data.exported) {
    const opt = document.createElement('option');
    opt.value = b.id;
    opt.textContent = `${b.projectName} (${b.fileCount} 文件)`;
    bundleSel.appendChild(opt);
  }

  const targetId = selectId || (data.exported[0] && data.exported[0].id);
  if (targetId) {
    bundleSel.value = targetId;
    await loadBundle(targetId);
  }
}

$('#bundleSelect').addEventListener('change', (e) => {
  if (e.target.value) loadBundle(e.target.value);
});

$('#btnCloseLog').addEventListener('click', () => {
  $('#logDrawer').classList.add('hidden');
});

$('#btnExport').addEventListener('click', async () => {
  const custom = $('#customProjectPath').value.trim();
  const projectPath = custom || $('#projectSelect').value;
  if (!projectPath) {
    alert('请先选择或输入工程文件路径 (.epro2 / .eprj3)');
    return;
  }

  const btn = $('#btnExport');
  btn.disabled = true;
  btn.textContent = '⏳ 正在导出...';
  $('#logDrawer').classList.remove('hidden');
  $('#logOutput').textContent = '';
  $('#logStatus').textContent = `正在通过嘉立创 CLI 导出: ${projectPath}`;

  try {
    const res = await fetch('/api/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectPath,
        includeStep: $('#optStep').checked,
        includeIbom: $('#optIbom').checked,
        headless: true,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '启动导出失败');

    const es = new EventSource(`/api/export/${data.jobId}/events`);
    es.addEventListener('log', (ev) => {
      const entry = JSON.parse(ev.data);
      const out = $('#logOutput');
      out.textContent += `[${entry.time.slice(11, 19)}] ${entry.text}\n`;
      out.scrollTop = out.scrollHeight;
    });
    es.addEventListener('done', async (ev) => {
      es.close();
      const payload = JSON.parse(ev.data);
      $('#logStatus').textContent = `导出完成: ${payload.exportId}`;
      btn.disabled = false;
      btn.textContent = '⚡ CLI 自动导出';
      await refreshProjects(payload.exportId);
    });
    es.addEventListener('fail', (ev) => {
      es.close();
      const payload = JSON.parse(ev.data);
      $('#logStatus').textContent = `导出失败: ${payload.error}`;
      btn.disabled = false;
      btn.textContent = '⚡ CLI 自动导出';
    });
  } catch (err) {
    $('#logOutput').textContent += `错误: ${err.message}\n`;
    btn.disabled = false;
    btn.textContent = '⚡ CLI 自动导出';
  }
});

// ---------------- Bundle Loader ----------------
let bundleRevision = 0;
async function loadBundle(id) {
  const revision = ++bundleRevision;
  const res = await fetch(`/api/exports/${encodeURIComponent(id)}/bundle`);
  if (!res.ok) return;
  const bundle = await res.json();
  if (revision !== bundleRevision) return;
  state.bundle = bundle;

  const m = bundle.manifest;
  $('#projectMeta').textContent = `${m.project?.name || id} · 导出时间: ${new Date(m.exportedAt).toLocaleString()} · 原理图 ${m.schematics?.length || 0} 页 · PCB ${m.pcbs?.length || 0} 块`;

  load3dFromBundle(bundle);
  loadSchematicsFromBundle(bundle);
  loadPcbFromBundle(bundle);
  loadBomAndFilesFromBundle(bundle);
}

// ---------------- 3D Three.js Viewer ----------------
function initThree() {
  const container = $('#threeContainer');
  const scene = new THREE.Scene();
  scene.background = IS_EMBEDDED ? null : new THREE.Color(0x0d1117);

  const initW = Math.max(1, container.clientWidth);
  const initH = Math.max(1, container.clientHeight);
  const camera = new THREE.PerspectiveCamera(42, initW / initH, 0.1, 5000);
  camera.position.set(80, 80, 100);

  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: IS_EMBEDDED });
  if (IS_EMBEDDED) renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(initW, initH);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.90;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.appendChild(renderer.domElement);

  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.44;

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;

  const hemi = new THREE.HemisphereLight(0xf1f5f9, 0x1e293b, 0.48);
  scene.add(hemi);

  const ambient = new THREE.AmbientLight(0xffffff, 0.30);
  scene.add(ambient);

  const dir1 = new THREE.DirectionalLight(0xffffff, 1.05);
  dir1.position.set(70, 130, 85);
  dir1.castShadow = true;
  dir1.shadow.mapSize.width = 2048;
  dir1.shadow.mapSize.height = 2048;
  dir1.shadow.camera.near = 10;
  dir1.shadow.camera.far = 320;
  dir1.shadow.camera.left = -68;
  dir1.shadow.camera.right = 68;
  dir1.shadow.camera.top = 68;
  dir1.shadow.camera.bottom = -68;
  dir1.shadow.bias = -0.0005;
  dir1.shadow.normalBias = 0.035;
  scene.add(dir1);

  const dir2 = new THREE.DirectionalLight(0xc7dcff, 0.42);
  dir2.position.set(-90, -85, -80);
  scene.add(dir2);

  const grid = new THREE.GridHelper(200, 20, 0x334155, 0x1e293b);
  grid.visible = false;
  scene.add(grid);

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let downPos = { x: 0, y: 0 };
  let downButton = -1;
  let detailView, lastHit, previousHit;
  renderer.domElement.addEventListener('dblclick', e => {
    if (!activeMode || e.button !== 0 || !lastHit || lastHit !== previousHit || lastHit !== state.selected3dComp) return;
    if (detailView?.comp === lastHit) {
      controls.target.copy(detailView.target);
      camera.position.copy(detailView.eye);
      controls.update();
      detailView = null;
    } else {
      detailView = {comp:lastHit, target:controls.target.clone(), eye:camera.position.clone()};
      focus3dOnComponent(lastHit);
    }
    lastHit = previousHit = null;
  });

  renderer.domElement.addEventListener('pointerdown', (e) => {
    downPos = { x: e.clientX, y: e.clientY };
    downButton = e.button;
  });
  renderer.domElement.addEventListener('pointerup', (e) => {
    previousHit = lastHit; lastHit = null;
    if (downButton !== 0 || e.button !== 0) return;
    const dist = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
    if (dist > 4 || !state.modelGroup) return;
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const targetMeshes = state.modelGroup.children.filter((c) => c !== state.connectionsGroup);
    const hits = raycaster.intersectObjects(targetMeshes, true);
    if (hits.length === 0) {
      clear3dSelection({ source: 'clear' });
      return;
    }
    const hit = hits[0];
    const localPt = state.modelGroup.worldToLocal(hit.point.clone());
    const result = pickComponentAtPoint(state.catalog, localPt.x, localPt.y, localPt.z);
    if (result.status === 'hit' && result.component) {
      lastHit = select3dComponent(result.component.designator, { focus: false, source: 'canvas' });
    } else if (result.status === 'ambiguous' && result.candidates.length > 0) {
      renderAmbiguousCandidates(result.candidates);
    } else {
      clear3dSelection({ source: 'clear' });
    }
  });

  const labelLayer = document.createElement('div');
  labelLayer.className = 'hf-3d-labels';
  const makePin = (cls) => {
    const el = document.createElement('div');
    el.className = 'hf-3d-pin ' + cls;
    el.innerHTML = '<span class="dot"></span><span class="txt"></span><span class="net"></span>';
    labelLayer.appendChild(el);
    return el;
  };
  const redPinEl = makePin('red');
  const blackPinEl = makePin('black');
  const calloutPinEl = makePin('callout');
  container.appendChild(labelLayer);

  const projectToScreen = (worldPos, w, h) => {
    if (!worldPos) return null;
    const ndc = worldPos.clone().project(camera);
    if (ndc.z < -1 || ndc.z > 1) return null;
    const x = (ndc.x * 0.5 + 0.5) * w;
    const y = (-ndc.y * 0.5 + 0.5) * h;
    if (x < -40 || x > w + 40 || y < -40 || y > h + 40) return null;
    return { x, y };
  };

  const placePin = (el, pos, label, net = '') => {
    if (!pos || !label) {
      el.classList.remove('visible');
      return;
    }
    el.querySelector('.txt').textContent = label;
    const netEl = el.querySelector('.net');
    netEl.textContent = net;
    netEl.hidden = !net;
    el.style.transform = `translate3d(${Math.round(pos.x)}px, ${Math.round(pos.y)}px, 0) translate(-50%, -100%)`;
    el.classList.add('visible');
  };

  const resolveCalloutWorld = (callout) => {
    if (!callout || !state.modelGroup) return null;
    if (callout.ref) {
      const target = String(callout.ref).trim().toUpperCase();
      const meta = state.probeOverlay?.getMeta?.(target);
      if (meta && state.probeOverlay?.resolveWorldPos) {
        const p = state.probeOverlay.resolveWorldPos(target);
        if (p) return p.add(new THREE.Vector3(0, 12, 0));
      }
      const comp = state.catalog.get(target);
      if (comp) {
        const side = comp.side === 'B' ? -1 : 1;
        const plane = side < 0 ? -1.75 : 0;
        const p = state.modelGroup.localToWorld(new THREE.Vector3(comp.x, comp.y, plane + side * 4));
        return p.add(new THREE.Vector3(0, side > 0 ? 7 : -7, 0));
      }
    }
    const anchors = state.probeOverlay?.getLabelAnchors?.();
    if (anchors?.redVisible && anchors?.blackVisible) {
      return anchors.redPos.clone().lerp(anchors.blackPos, 0.5).add(new THREE.Vector3(0, 10, 0));
    }
    return state.modelCenter ? state.modelCenter.clone().add(new THREE.Vector3(0, 12, 0)) : null;
  };

  const update3dLabels = () => {
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (w < 10 || h < 10 || state.activeTab !== '3d') {
      redPinEl.classList.remove('visible');
      blackPinEl.classList.remove('visible');
      calloutPinEl.classList.remove('visible');
      return;
    }

    const anchors = state.probeOverlay?.getLabelAnchors?.();
    const pair = state.probeOverlay?.target;
    let rPos = null;
    let bPos = null;
    let rNet = '';
    let bNet = '';
    if (anchors?.redVisible && pair?.red) {
      rPos = projectToScreen(anchors.redPos, w, h);
      rNet = state.probeOverlay?.getMeta?.(pair.red)?.net || '';
    }
    if (anchors?.blackVisible && pair?.black) {
      bPos = projectToScreen(anchors.blackPos, w, h);
      bNet = state.probeOverlay?.getMeta?.(pair.black)?.net || '';
    }
    // Keep red & black floating labels from overlapping on adjacent pins.
    if (rPos && bPos && Math.abs(rPos.x - bPos.x) < 110 && Math.abs(rPos.y - bPos.y) < 30) {
      if (rPos.y <= bPos.y) {
        rPos.y -= 18;
        bPos.y += 16;
      } else {
        bPos.y -= 18;
        rPos.y += 16;
      }
    }
    placePin(redPinEl, rPos, pair?.red ? '红笔 · ' + pair.red : '', rNet);
    placePin(blackPinEl, bPos, pair?.black ? '黑笔 · ' + pair.black : '', bNet);

    const co = state.modelCallout;
    if (co && co.text && (!co.expiresAt || performance.now() < co.expiresAt)) {
      calloutPinEl.classList.toggle('warn', co.tone === 'warn' || co.tone === 'error');
      const cp = projectToScreen(resolveCalloutWorld(co), w, h);
      placePin(calloutPinEl, cp, co.text, '');
    } else {
      if (co && co.expiresAt && performance.now() >= co.expiresAt) state.modelCallout = null;
      calloutPinEl.classList.remove('visible');
    }
  };

  const drawSelection = makeSelectionPass(renderer);
  const drawProbeSelection = makeSelectionPass(renderer, { xray: true });
  controls.addEventListener('start', () => {
    state.cameraTween = null;
  });
  function animate() {
    requestAnimationFrame(animate);
    const tw = state.cameraTween;
    if (tw) {
      const elapsed = performance.now() - tw.start;
      const raw = Math.min(1, elapsed / tw.duration);
      const t = 1 - Math.pow(1 - raw, 3);
      camera.position.lerpVectors(tw.fromPos, tw.toPos, t);
      controls.target.lerpVectors(tw.fromTarget, tw.toTarget, t);
      if (tw.fromFov !== tw.toFov) {
        camera.fov = tw.fromFov + (tw.toFov - tw.fromFov) * t;
        camera.updateProjectionMatrix();
      }
      if (raw >= 1) state.cameraTween = null;
    }
    controls.autoRotate = state.autoRotate;
    controls.update();
    state.probeOverlay?.tick();
    renderer.render(scene, camera);
    if (state.selected3dComp) drawSelection({scene,camera,grid,probeLayer:state.probeOverlay?.layer,...state,components:[state.selected3dComp]});
    const highlighted = (state.highlighted3dComps || []).filter(Boolean);
    if (highlighted.length && state.connectionsGroup) drawProbeSelection({scene,camera,grid,probeLayer:state.probeOverlay?.layer,...state,components:highlighted});
    update3dLabels();
  }
  animate();

  window.addEventListener('resize', resizeThree);
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => resizeThree());
    ro.observe(container);
  }
  state.three = { scene, camera, renderer, controls, grid };
}

function resizeThree() {
  if (!state.three) return;
  const container = $('#threeContainer');
  const w = Math.max(1, container.clientWidth);
  const h = Math.max(1, container.clientHeight);
  state.three.camera.aspect = w / h;
  state.three.camera.updateProjectionMatrix();
  state.three.renderer.setSize(w, h);
}

function tweenCameraTo(toTarget, toPos, toFov = state.three?.camera.fov, duration = 620) {
  if (!state.three) return;
  const { camera, controls } = state.three;
  const targetFov = Number.isFinite(toFov) ? toFov : camera.fov;
  const unchanged =
    camera.position.distanceTo(toPos) < 0.08 &&
    controls.target.distanceTo(toTarget) < 0.08 &&
    Math.abs(camera.fov - targetFov) < 0.1;
  if (unchanged || duration <= 0) {
    state.cameraTween = null;
    controls.target.copy(toTarget);
    camera.position.copy(toPos);
    if (Math.abs(camera.fov - targetFov) >= 0.01) {
      camera.fov = targetFov;
      camera.updateProjectionMatrix();
    }
    controls.update();
    return;
  }
  state.cameraTween = {
    start: performance.now(),
    duration,
    fromPos: camera.position.clone(),
    toPos: toPos.clone(),
    fromTarget: controls.target.clone(),
    toTarget: toTarget.clone(),
    fromFov: camera.fov,
    toFov: targetFov,
  };
}

function setCameraPreset(preset) {
  if (!state.three) return;
  const { camera } = state.three;
  const c = state.modelCenter;
  const fov = preset === 'reference' ? 25 : 42;
  const direction = new THREE.Vector3(...({
    reference: [0.39,0.69,1], top: [0,1,0.00001], bottom: [0,-1,0.00001], front:[0,0.15,1],
  }[preset] || [0.65,0.72,0.68])).normalize();
  const right = new THREE.Vector3().crossVectors(camera.up,direction).normalize();
  const up = new THREE.Vector3().crossVectors(direction,right);
  const slope = Math.tan(fov*Math.PI/360);
  let distance = 0;
  const half = state.modelHalfSize;
  if (!half) return;
  for (const x of [-half.x,half.x]) for (const y of [-half.y,half.y]) for (const z of [-half.z,half.z]) {
    const point = new THREE.Vector3(x,y,z);
    const span = Math.max(Math.abs(point.dot(right))/camera.aspect,Math.abs(point.dot(up)));
    distance = Math.max(distance,point.dot(direction) + 1.12*span/slope);
  }
  tweenCameraTo(c, c.clone().addScaledVector(direction, distance), fov, 650);
}

function createStandardMatFromMtl(m, role) {
  const c = m.color ? m.color.clone() : new THREE.Color(0x94a3b8);
  let metalness = 0.05;
  let roughness = 0.62;

  if (role === 'top_silkscreen') {
    metalness = 0.0;
    roughness = 0.85;
  } else if (role === 'top_copper_surface' || role === 'bottom_copper_surface') {
    metalness = 0.05;
    roughness = 0.76;
  } else if (role === 'fr4_substrate') {
    metalness = 0.04;
    roughness = 0.62;
  } else if (role === 'component_matte_plastic') {
    metalness = 0.03;
    roughness = 0.70;
  } else if (role === 'component_white_ceramic') {
    // Keep white ceramic / LED body true dielectric white (never dyed green)
    metalness = 0.04;
    roughness = 0.44;
  } else if (role === 'component_metal') {
    metalness = 0.72;
    roughness = 0.28;
  }

  const mat = new THREE.MeshStandardMaterial({
    name: `${m.name || 'mat'}_${role}`,
    color: c,
    map: m.map || null,
    transparent: m.transparent,
    opacity: m.opacity,
    side: THREE.DoubleSide,
    metalness,
    roughness,
    wireframe: state.wireframe,
  });
  mat.userData.boardRole = role;
  mat.userData.originalColor = c.clone();
  return mat;
}

function applyMaterialMode(mode = state.materialMode) {
  state.materialMode = mode === 'reference' && state.referenceMeshes ? 'reference' : mode === 'dark-mask-assist' ? mode : 'original';
  const reference = state.materialMode === 'reference';
  const isDarkMask = state.materialMode === 'dark-mask-assist';

  const group = state.modelGroup;
  if (group && state.sourceMeshes) {
    // Only rebuild geometry on a separate copy for the optional layer overlay.
    if (isDarkMask && !state.assistMeshes) {
      const copy = new THREE.Group();
      for (const child of state.sourceMeshes) copy.add(child.clone(true));
      copy.traverse((obj) => {
        if (obj.isMesh) obj.geometry = obj.geometry.clone();
      });
      processLoadedObjGroup(copy);
      const colors = {
        top_silkscreen: 0xf8fafc, top_copper_surface: 0x19693b,
        bottom_copper_surface: 0x165c34, fr4_substrate: 0x0d3d22,
      };
      for (const [role, mats] of state.boardLayerMaterials) {
        if (colors[role] !== undefined) for (const mat of mats) mat.color.setHex(colors[role]);
      }
      state.assistMeshes = [...copy.children];
    }
    const visible = reference ? state.referenceMeshes : isDarkMask ? state.assistMeshes : state.sourceMeshes;
    for (const meshes of [state.sourceMeshes,state.assistMeshes,state.referenceMeshes]) {
      if (meshes && meshes !== visible) for (const child of meshes) group.remove(child);
    }
    if (state.darkBg3d && state.three.scene.background) state.three.scene.background.setHex(reference ? 0 : 0x0d1117);
    for (const child of visible) {
      if (child.parent !== group) group.add(child);
      child.traverse(obj => {
        if (!obj.isMesh) return;
        for (const m of [].concat(obj.material)) m.wireframe = state.wireframe;
      });
    }
    applyXray3d();
  }

  const btn = $('#btnMaterialMode');
  if (btn) {
    btn.classList.toggle('active', isDarkMask || reference);
    btn.title = state.referenceMeshes ? '按嘉立创截图校准的蓝色阻焊 / 导出原色 / 深色辅助' : '导出材质 / 深色辅助';
    btn.textContent = reference ? '材质：嘉立创蓝' : isDarkMask ? '深色阻焊 (辅助)' : '材质：导出';
  }
}

function buildSubMeshFromBuckets(posAttr, normAttr, buckets, srcMat) {
  const created = [];
  for (const [role, triIndices] of Object.entries(buckets)) {
    if (triIndices.length === 0) continue;
    const vertCount = triIndices.length * 3;
    const positions = new Float32Array(vertCount * 3);
    const normals = normAttr ? new Float32Array(vertCount * 3) : null;
    const zLift = role === 'top_silkscreen' ? 0.005 : 0;

    let dst = 0;
    for (const triStart of triIndices) {
      for (let k = 0; k < 3; k++) {
        const vi = triStart + k;
        positions[dst * 3] = posAttr.getX(vi);
        positions[dst * 3 + 1] = posAttr.getY(vi);
        positions[dst * 3 + 2] = posAttr.getZ(vi) + zLift;
        if (normals && normAttr) {
          normals[dst * 3] = normAttr.getX(vi);
          normals[dst * 3 + 1] = normAttr.getY(vi);
          normals[dst * 3 + 2] = normAttr.getZ(vi);
        }
        dst++;
      }
    }

    const subGeo = new THREE.BufferGeometry();
    subGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    if (normals) {
      subGeo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    } else {
      subGeo.computeVertexNormals();
    }

    const mat = createStandardMatFromMtl(srcMat, role);
    if (!state.boardLayerMaterials.has(role)) {
      state.boardLayerMaterials.set(role, []);
    }
    state.boardLayerMaterials.get(role).push(mat);

    const mesh = new THREE.Mesh(subGeo, mat);
    mesh.name = `__board_${role}__`;
    mesh.receiveShadow = true;
    mesh.castShadow = role === 'fr4_substrate';
    created.push(mesh);
  }
  return created;
}

function processLoadedObjGroup(group) {
  state.boardLayerMaterials.clear();
  const replacements = [];

  group.traverse((child) => {
    if (!child.isMesh || !child.material) return;
    const geo = child.geometry;
    if (geo && !geo.attributes.normal) {
      geo.computeVertexNormals();
    }
    const pos = geo?.attributes?.position;
    const norm = geo?.attributes?.normal || null;

    if (Array.isArray(child.material) && pos && !geo.index && geo.groups && geo.groups.length > 0) {
      const groupBoxes = child.material.map(() => new THREE.Box3());
      const v = new THREE.Vector3();
      for (const g of geo.groups) {
        const box = groupBoxes[g.materialIndex];
        if (!box) continue;
        const end = g.start + g.count;
        for (let i = g.start; i < end; i++) {
          v.fromBufferAttribute(pos, i);
          box.expandByPoint(v);
        }
      }

      const compPositions = [];
      const compNormals = [];
      const compGroups = [];
      const compMaterials = [];
      const matRemap = new Map();
      const boardSubMeshes = [];

      for (const g of geo.groups) {
        const srcMat = child.material[g.materialIndex];
        const gBox = groupBoxes[g.materialIndex];
        if (!srcMat || !gBox || gBox.isEmpty()) continue;

        const spanX = gBox.max.x - gBox.min.x;
        const isBoardLayerGroup = spanX > 40 && gBox.max.z <= 0.05 && gBox.min.z >= -1.9;

        if (isBoardLayerGroup) {
          // Split board-spanning geometry cleanly by actual Z plane:
          // Z≈0.000 top silkscreen, Z≈-0.050 top copper, Z≈-1.750 bottom copper, Z∈[-1.700,-0.100] FR4 substrate
          const buckets = {
            top_silkscreen: [],
            top_copper_surface: [],
            bottom_copper_surface: [],
            fr4_substrate: [],
          };
          const end = g.start + g.count;
          for (let i = g.start; i + 2 < end; i += 3) {
            const z0 = pos.getZ(i);
            const z1 = pos.getZ(i + 1);
            const z2 = pos.getZ(i + 2);
            const minZ = Math.min(z0, z1, z2);
            const maxZ = Math.max(z0, z1, z2);
            const isFlat = (maxZ - minZ) < 0.008;
            const role = classifyBoardMaterialPart({
              spanX,
              minZ,
              maxZ,
              zPlane: isFlat ? (z0 + z1 + z2) / 3 : null,
            });
            if (buckets[role]) buckets[role].push(i);
            else buckets.fr4_substrate.push(i);
          }
          boardSubMeshes.push(...buildSubMeshFromBuckets(pos, norm, buckets, srcMat));
        } else {
          // 3D component mesh group: preserve true dielectric / metal / plastic properties
          const c = srcMat.color ? srcMat.color : new THREE.Color(0x94a3b8);
          const s = srcMat.specular ? srcMat.specular : new THREE.Color(0x111111);
          const colorLum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
          const specLum = 0.2126 * s.r + 0.7152 * s.g + 0.0722 * s.b;
          const maxCh = Math.max(c.r, c.g, c.b);
          const minCh = Math.min(c.r, c.g, c.b);
          const isNeutral = (maxCh - minCh) < 0.08;
          const isWhite = colorLum > 0.88 && isNeutral;
          const role = classifyBoardMaterialPart({
            colorLum,
            specLum,
            isNeutral,
            isWhite,
            spanX,
            minZ: gBox.min.z,
            maxZ: gBox.max.z,
          });

          if (!matRemap.has(g.materialIndex)) {
            matRemap.set(g.materialIndex, compMaterials.length);
            compMaterials.push(createStandardMatFromMtl(srcMat, role));
          }
          const newMatIdx = matRemap.get(g.materialIndex);
          const startVert = compPositions.length / 3;
          const end = g.start + g.count;
          for (let i = g.start; i < end; i++) {
            compPositions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
            if (norm) compNormals.push(norm.getX(i), norm.getY(i), norm.getZ(i));
          }
          compGroups.push({ start: startVert, count: g.count, materialIndex: newMatIdx });
        }
      }

      const newMeshes = [...boardSubMeshes];
      if (compPositions.length > 0) {
        const compGeo = new THREE.BufferGeometry();
        compGeo.setAttribute('position', new THREE.Float32BufferAttribute(compPositions, 3));
        if (compNormals.length === compPositions.length) {
          compGeo.setAttribute('normal', new THREE.Float32BufferAttribute(compNormals, 3));
        } else {
          compGeo.computeVertexNormals();
        }
        for (const cg of compGroups) {
          compGeo.addGroup(cg.start, cg.count, cg.materialIndex);
        }
        const compMesh = new THREE.Mesh(compGeo, compMaterials);
        compMesh.name = '__components3d__';
        compMesh.castShadow = true;
        compMesh.receiveShadow = true;
        newMeshes.push(compMesh);
      }

      if (newMeshes.length > 0) {
        replacements.push({ parent: child.parent, oldChild: child, newMeshes });
      }
      return;
    }

    // Fallback for single-material meshes
    const geoBox = pos ? new THREE.Box3().setFromBufferAttribute(pos) : null;
    const srcMat = Array.isArray(child.material) ? child.material[0] : child.material;
    const c = srcMat.color ? srcMat.color : new THREE.Color(0x94a3b8);
    const s = srcMat.specular ? srcMat.specular : new THREE.Color(0x111111);
    const colorLum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    const specLum = 0.2126 * s.r + 0.7152 * s.g + 0.0722 * s.b;
    const role = classifyBoardMaterialPart({
      colorLum,
      specLum,
      isNeutral: (Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b)) < 0.08,
      isWhite: colorLum > 0.88,
      spanX: geoBox ? geoBox.max.x - geoBox.min.x : 0,
      minZ: geoBox ? geoBox.min.z : 0,
      maxZ: geoBox ? geoBox.max.z : 0,
    });
    const upgraded = createStandardMatFromMtl(srcMat, role);
    if (role.startsWith('top_') || role.startsWith('bottom_') || role === 'fr4_substrate') {
      if (!state.boardLayerMaterials.has(role)) state.boardLayerMaterials.set(role, []);
      state.boardLayerMaterials.get(role).push(upgraded);
      child.receiveShadow = true;
    } else {
      child.castShadow = true;
      child.receiveShadow = true;
    }
    child.material = upgraded;
  });

  for (const rep of replacements) {
    rep.parent.remove(rep.oldChild);
    rep.oldChild.geometry?.dispose?.();
    for (const nm of rep.newMeshes) {
      rep.parent.add(nm);
    }
  }
}

async function load3dFromBundle(bundle) {
  if (!state.three) initThree();
  const { scene } = state.three;

  if (state.modelGroup) {
    disposeConnectionsGroup();
    for (const mesh of [...state.sourceMeshes, ...(state.assistMeshes || [])]) {
      mesh.traverse(o => {
        o.geometry?.dispose();
        if (o.material) for (const m of [].concat(o.material)) m.dispose();
      });
    }
    for (const mesh of state.referenceMeshes || []) mesh.traverse(o=>{
      if(o.isMesh) for(const m of [].concat(o.material)) m.dispose();
    });
    state.referenceLayers?.top.dispose();
    state.referenceLayers?.bottom.dispose();
    state.referenceLayers = state.referenceMeshes = null;
    state.sourceMeshes = state.assistMeshes = null;
    state.boardLayerMaterials.clear();
    state.probeOverlay?.dispose();
    state.probeOverlay = null;
    scene.remove(state.modelGroup);
    state.modelGroup = null;
  }
  state.modelLoaded = false;

  const pcb = (bundle.pcbs || []).find((p) => p.model3dExtracted?.obj);
  setXray3d(false);
  const primaryPcb = pcb || (bundle.pcbs || [])[0] || null;
  state.netsData = primaryPcb?.netsData || null;
  const built = buildComponentCatalog({
    bom: primaryPcb?.bom || [],
    pnp: primaryPcb?.pnp || [],
    netsData: state.netsData,
    testPoints: bundle.testPoints || [],
  });
  state.catalog = built.catalog;
  state.netEndpoints = built.netEndpoints;
  state.connectionsGroup = null;
  clear3dSelection({ silent: false, source: 'project-reset' });

  if (!pcb) {
    $('#status3d').textContent = '当前导出包无 3D OBJ 模型';
    return;
  }

  const { obj, mtl } = pcb.model3dExtracted;
  const objUrl = `${bundle.baseUrl}/${obj}`;
  const mtlUrl = mtl ? `${bundle.baseUrl}/${mtl}` : null;
  $('#status3d').textContent = '正在加载 3D 模型...';

  const loadError = err => {
    if (state.bundle === bundle) $('#status3d').textContent = '3D 加载失败 ' + (err.message || err.type || err);
  };
  const onLoaded = async (group) => {
    if (state.bundle !== bundle) return;
    const layers = await loadReferenceLayers(bundle,pcb);
    if (state.bundle !== bundle) {
      layers?.top.dispose();
      layers?.bottom.dispose();
      return;
    }
    state.referenceLayers = layers;
    state.referenceMeshes = layers && buildReferenceMeshes(group.children,layers);
    // Rotate -90 deg on X so Z-up PCB lies flat on XZ ground
    group.rotation.x = -Math.PI / 2;
    group.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(group);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    group.position.sub(center);
    group.position.y += size.y / 2;
    group.updateMatrixWorld(true);

    const box2 = new THREE.Box3().setFromObject(group);
    state.modelHalfSize = size.clone().multiplyScalar(0.5);
    state.modelCenter = box2.getCenter(new THREE.Vector3());
    state.modelRadius = Math.max(10, box2.getSize(new THREE.Vector3()).length() / 2);

    state.modelGroup = group;
    state.sourceMeshes = [...group.children];
    state.assistMeshes = null;
    state.boardLayerMaterials.clear();
    state.materialMode = state.referenceMeshes ? 'reference' : 'original';
    state.connectionsGroup = new THREE.Group();
    state.connectionsGroup.name = '__connectionsOverlay__';
    group.add(state.connectionsGroup);
    scene.add(group);
    applyMaterialMode(state.materialMode);
    state.modelLoaded = true;
    resolveHighlighted3dComps();
    resizeThree();
    setCameraPreset(state.referenceMeshes ? 'reference' : 'iso');
    $('#status3d').textContent = `3D 就绪 (${size.x.toFixed(0)}×${size.z.toFixed(0)} mm)`;
    window.dispatchEvent(new CustomEvent('hackflows:model-loaded', {
      detail: {
        projectId: state.bundle?.id || '',
        projectName: state.bundle?.manifest?.project?.name || '',
        componentCount: state.catalog.size,
      },
    }));
  };

  if (mtlUrl) {
    const mtlLoader = new MTLLoader();
    mtlLoader.load(mtlUrl, (materials) => {
      if (state.bundle !== bundle) return;
      materials.preload();
      const objLoader = new OBJLoader();
      objLoader.setMaterials(materials);
      objLoader.load(objUrl, onLoaded, undefined, loadError);
    }, undefined, loadError);
  } else {
    const objLoader = new OBJLoader();
    objLoader.load(objUrl, onLoaded, undefined, loadError);
  }
}

function resetAll3d() {
  state.dimCircuit = false;
  state.modelCallout = null;
  setXray3d(false);
  applyXray3d();
  setHighlighted3dComponents([]);
  clear3dSelection({ source: 'reset' });
  if (state.three) setCameraPreset(state.referenceMeshes ? 'reference' : 'iso');
  closeMoreMenu();
}

$$('[data-cam]').forEach((btn) => {
  btn.addEventListener('click', () => {
    setCameraPreset(btn.dataset.cam);
    closeMoreMenu();
  });
});

$('#btnResetAll3d')?.addEventListener('click', () => resetAll3d());

window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = (e.target?.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;
  if ((e.key === 'r' || e.key === 'R') && state.activeTab === '3d') {
    e.preventDefault();
    resetAll3d();
  }
});

function closeMoreMenu() {
  const menu = $('#moreMenu3d');
  const btn = $('#btnMore3d');
  if (menu) menu.classList.add('hidden');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

$('#btnMore3d')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const menu = $('#moreMenu3d');
  const isHidden = menu.classList.toggle('hidden');
  $('#btnMore3d').setAttribute('aria-expanded', String(!isHidden));
});
document.addEventListener('click', (e) => {
  if (!e.target.closest?.('.more-menu-wrap')) closeMoreMenu();
});

$('#btnMaterialMode')?.addEventListener('click', () => {
  const modes = state.referenceMeshes ? ['reference','original','dark-mask-assist'] : ['original','dark-mask-assist'];
  applyMaterialMode(modes[(modes.indexOf(state.materialMode)+1)%modes.length]);
});

$('#btnWireframe').addEventListener('click', (e) => {
  state.wireframe = !state.wireframe;
  e.target.classList.toggle('active', state.wireframe);
  if (state.modelGroup) {
    state.modelGroup.traverse((c) => {
      if (c === state.connectionsGroup || c.parent === state.connectionsGroup) return;
      if (c.isMesh && c.material) {
        const mats = Array.isArray(c.material) ? c.material : [c.material];
        mats.forEach((m) => { m.wireframe = state.wireframe; });
      }
    });
  }
  closeMoreMenu();
});

$('#btnAutoRotate').addEventListener('click', (e) => {
  state.autoRotate = !state.autoRotate;
  e.target.classList.toggle('active', state.autoRotate);
  closeMoreMenu();
});

$('#btnGrid').addEventListener('click', (e) => {
  if (!state.three) return;
  state.three.grid.visible = !state.three.grid.visible;
  e.target.classList.toggle('active', state.three.grid.visible);
  closeMoreMenu();
});

$('#btnTheme3d').addEventListener('click', (e) => {
  if (!state.three) return;
  state.darkBg3d = !state.darkBg3d;
  state.three.scene.background = state.darkBg3d
    ? (IS_EMBEDDED ? null : new THREE.Color(state.materialMode === 'reference' ? 0 : 0x0d1117))
    : new THREE.Color(0xf1f5f9);
  e.target.textContent = state.darkBg3d ? '浅色背景' : '深色背景';
  closeMoreMenu();
});

$('#btnScreenshot3d').addEventListener('click', () => {
  if (!state.three) return;
  state.three.renderer.render(state.three.scene, state.three.camera);
  const url = state.three.renderer.domElement.toDataURL('image/png');
  const a = document.createElement('a');
  a.href = url;
  a.download = 'pcb_3d_preview.png';
  a.click();
  closeMoreMenu();
});

// ---------------- 3D Component Selection, Layer-Accurate Net Tracing & Shared Inspector ----------------
function getInspectorPayload() {
  const comp = state.selected3dComp;
  const activeNet = state.activeNet3d;
  const netSummary = activeNet ? buildNetSummary(state.netsData, state.netEndpoints, activeNet) : null;
  return {
    projectId: state.bundle?.id || '',
    projectName: state.bundle?.manifest?.project?.name || '',
    component: comp || null,
    candidates: state.ambiguousCandidates || [],
    activeNet: activeNet || null,
    selectedPad: state.selectedPad3d || null,
    netSummary,
    netEndpoints: state.netEndpoints,
    catalog: state.catalog,
    netsData: state.netsData,
    componentCount: state.catalog.size,
    xray3d: state.xray3d,
    materialMode: state.materialMode,
  };
}

function getInspectorActions() {
  return {
    onSelectComponent: (des, opts) => select3dComponent(des, opts),
    onToggleNet: (net, pad) => toggle3dNet(net, pad),
    onFocusNet: (net) => focus3dOnNet(net),
    onToggleXray: (enabled) => setXray3d(enabled),
    onSetCamera: (preset) => setCameraPreset(preset),
    onLocateSchematic: (des) => {
      switchTab('sch');
      $('#schSearchInput').value = des;
      searchSchematic(des);
    },
    onLocatePcb: (des) => {
      switchTab('pcb');
      $('#pcbSearchInput').value = des;
      focusPcbDesignator(des);
    },
  };
}

function emitSelectionEvent(source = 'inspector') {
  state.eventSeq += 1;
  const comp = state.selected3dComp;
  const activeNet = state.activeNet3d;
  const netSummary = activeNet ? buildNetSummary(state.netsData, state.netEndpoints, activeNet) : null;
  const infoEl = $('#picked3dInfo');
  if (infoEl) {
    infoEl.dataset.designator = comp ? comp.designator : '';
    infoEl.dataset.activeNet = activeNet || '';
    infoEl.dataset.selectedPad = state.selectedPad3d || '';
  }
  const detail = {
    eventId: state.eventSeq,
    source,
    projectId: state.bundle?.id || '',
    projectName: state.bundle?.manifest?.project?.name || '',
    designator: comp ? comp.designator : null,
    selectedPad: state.selectedPad3d || null,
    activeNet: activeNet || null,
    isTestPoint: Boolean(comp?.testPoint),
    component: comp || null,
    candidates: state.ambiguousCandidates || [],
    netSummary,
    xray3d: state.xray3d,
    materialMode: state.materialMode,
  };
  window.dispatchEvent(new CustomEvent('hackflows:selection-change', { detail }));
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'hackflows:selection-change', detail }, window.location.origin);
    }
  } catch {}
}

function disposeConnectionsGroup() {
  if (!state.connectionsGroup) return;
  while (state.connectionsGroup.children.length > 0) {
    const child = state.connectionsGroup.children[0];
    child.geometry?.dispose?.();
    if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose?.());
    else child.material?.dispose?.();
    state.connectionsGroup.remove(child);
  }
}

function renderStandaloneInspector() {
  if (IS_EMBEDDED) return;
  renderInspectorContent($('#picked3dInfo'), getInspectorPayload(), getInspectorActions());
}

function clear3dSelection({ silent = false, source = 'clear' } = {}) {
  state.circuitNet=null
  if(state.dimCircuit){state.dimCircuit=false;applyXray3d()}
  if (state.savedView && state.three && source !== 'project-reset') {
    if (state.savedView.xray !== state.xray3d) setXray3d(state.savedView.xray);
  }
  state.savedView = null;
  state.selected3dComp = null;
  state.selectedPad3d = null;
  state.activeNet3d = null;
  state.ambiguousCandidates = [];
  disposeConnectionsGroup();
  $('#btnClear3dNet')?.classList.add('hidden');
  const searchInput = $('#search3dInput');
  if (searchInput) searchInput.value = '';
  renderStandaloneInspector();
  if (!silent) emitSelectionEvent(source);
}

function focus3dOnComponent(comp) {
  if (!comp || !state.three || !state.modelGroup) return;
  const { camera, controls } = state.three;
  const box = comp.physicalBox;
  const side = comp.side === 'B' ? -1 : 1;
  const plane = side < 0 ? -1.75 : 0;
  // Fit tall connectors and test loops using the actual exported vertices.
  let height = 0;
  for (const child of state.sourceMeshes) child.traverse(obj => {
    const pos = obj.geometry?.attributes.position;
    if (!pos) return;
    for (let i=0; i<pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i);
      if (x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY)
        height = Math.max(height, (pos.getZ(i)-plane)*side);
    }
  });
  const worldTarget = state.modelGroup.localToWorld(new THREE.Vector3(comp.x,comp.y,plane + side*height/2));
  const offset = camera.position.clone().sub(controls.target).normalize();
  const span = Math.hypot(box.w,box.h,height);
  const desiredDist = Math.max(15, span * 1.9 / Math.min(1,camera.aspect));
  offset.y = side * Math.max(0.82,Math.abs(offset.y));
  offset.setLength(desiredDist * Math.tan(21*Math.PI/180)/Math.tan(camera.fov*Math.PI/360));
  tweenCameraTo(worldTarget, worldTarget.clone().add(offset), camera.fov, 600);
}

function focus3dOnNet(netName = state.activeNet3d) {
  if (!netName || !state.three || !state.modelGroup) return null;
  const summary = buildNetSummary(state.netsData, state.netEndpoints, netName);
  if (!summary?.bounds) return null;
  const { camera, controls } = state.three;
  const { cx, cy, spanX, spanY } = summary.bounds;
  const localTarget = new THREE.Vector3(cx, cy, -0.4);
  const worldTarget = state.modelGroup.localToWorld(localTarget);

  const desiredDist = Math.max(48, Math.hypot(spanX,spanY)*1.58 / Math.min(1,camera.aspect));
  const offset = new THREE.Vector3(desiredDist * 0.25, desiredDist * 0.92, desiredDist * 0.42);
  offset.setLength(desiredDist * Math.tan(21*Math.PI/180)/Math.tan(camera.fov*Math.PI/360));
  tweenCameraTo(worldTarget, worldTarget.clone().add(offset), camera.fov, 600);
  return summary.bounds;
}

function select3dComponent(designator, { focus = false, activeNet = null, selectedPad = null, source = 'inspector', dim=false } = {}) {
  const target = String(designator || '').trim().toUpperCase();
  if (!target) {
    clear3dSelection({ source: 'clear' });
    return null;
  }
  let comp = state.catalog.get(target) || null;
  if (!comp) {
    for (const c of state.catalog.values()) {
      if (c.designator.toUpperCase() === target) {
        comp = c;
        break;
      }
    }
  }
  if (!comp) return null;

  if(source==='eda'&&state.circuitNet&&comp===state.selected3dComp)return comp;
  state.circuitNet=source==='circuit'?activeNet:null;
  if(!!state.dimCircuit!==!!dim){state.dimCircuit=!!dim;applyXray3d()}

  if (!state.savedView && state.three) {
    state.savedView = {fov:state.three.camera.fov,eye:state.three.camera.position.clone(),target:state.three.controls.target.clone(),xray:state.xray3d};
  }
  state.selected3dComp = comp;
  state.ambiguousCandidates = [];
  state.activeNet3d = activeNet && comp.nets.includes(activeNet) ? activeNet : null;
  state.selectedPad3d = selectedPad ? String(selectedPad) : null;

  // Keep search input synchronized with currently selected designator (jumping to TP4 updates from U1 -> TP4)
  const searchInput = $('#search3dInput');
  if (searchInput) searchInput.value = comp.designator;

  render3dHighlightAndInspector();
  if (focus && !(activeMode && ['eda','search'].includes(source))) focus3dOnComponent(comp);
  emitSelectionEvent(source);
  return comp;
}

function toggle3dNet(netName, padNumber = null) {
  state.circuitNet=null;
  if(state.dimCircuit){state.dimCircuit=false;applyXray3d()}
  if (!state.selected3dComp || !netName) return;
  const cleanPad = padNumber ? String(padNumber) : null;
  if (state.activeNet3d === netName && (!cleanPad || state.selectedPad3d === cleanPad)) {
    state.activeNet3d = null;
    state.selectedPad3d = null;
  } else {
    state.activeNet3d = netName;
    state.selectedPad3d = cleanPad || (state.selected3dComp.pins.find((p) => p.net === netName)?.padNumber || null);
  }
  render3dHighlightAndInspector();
  emitSelectionEvent('inspector');
}

function renderAmbiguousCandidates(candidates) {
  state.selected3dComp = null;
  state.selectedPad3d = null;
  state.activeNet3d = null;
  state.ambiguousCandidates = candidates;
  disposeConnectionsGroup();
  $('#btnClear3dNet')?.classList.remove('hidden');
  renderStandaloneInspector();
  emitSelectionEvent('canvas');
}

function addDashedTraceSegment(t, z, width, colorHex) {
  const dx = t.x2 - t.x1;
  const dy = t.y2 - t.y1;
  const len = Math.hypot(dx, dy);
  if (len < 0.01) return;
  const angle = Math.atan2(dy, dx);
  const ux = dx / len;
  const uy = dy / len;
  const dashLen = 1.35;
  const gapLen = 0.85;
  const mat = new THREE.MeshBasicMaterial({ color: colorHex, toneMapped:false });

  if (len <= dashLen * 1.15) {
    const geo = new THREE.BoxGeometry(len, width, 0.10);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set((t.x1 + t.x2) / 2, (t.y1 + t.y2) / 2, z);
    mesh.rotation.z = angle;
    state.connectionsGroup.add(mesh);
    return;
  }

  for (let d = 0; d < len; d += dashLen + gapLen) {
    const segLen = Math.min(dashLen, len - d);
    if (segLen < 0.18) break;
    const mid = d + segLen / 2;
    const geo = new THREE.BoxGeometry(segLen, width, 0.10);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(t.x1 + ux * mid, t.y1 + uy * mid, z);
    mesh.rotation.z = angle;
    state.connectionsGroup.add(mesh);
  }
}

function render3dHighlightAndInspector() {
  const comp = state.selected3dComp;
  if (!comp) return;

  disposeConnectionsGroup();
  $('#btnClear3dNet')?.classList.remove('hidden');

  // 2. Single-net trace rendering with verified real layer Z heights:
  //    Top copper Z = +0.09 (solid orange), Bottom copper Z = -1.83 (dashed cyan), Vias = gold barrels + top/bottom transition rings
  const activeNet = state.activeNet3d;
  const endpoints = activeNet ? (state.netEndpoints.get(activeNet) || []) : [];

  if (activeNet && state.connectionsGroup && state.netsData) {
    const topColor = getNetColor(activeNet, 0);
    const bottomColor = '#00d2ff';
    const viaColor = '#facc15';
    const topMat = new THREE.MeshBasicMaterial({ color: topColor, toneMapped:false });

    for (const t of state.netsData.tracks || []) {
      if (t.net !== activeNet) continue;
      const dx = t.x2 - t.x1;
      const dy = t.y2 - t.y1;
      const len = Math.hypot(dx, dy);
      if (len < 0.01) continue;
      const isBottom = t.layer === 2;
      const width = Math.max(0.38, Math.min(1.1, (t.w || 0.25) * 1.65));

      if (isBottom) {
        // Real bottom surface (below OBJ Z=-1.750); NEVER drawn on top layer!
        addDashedTraceSegment(t, -1.83, width, bottomColor);
      } else {
        // Real top surface (above OBJ Z=0.000 silkscreen)
        const segGeo = new THREE.BoxGeometry(len + width * 0.35, width, 0.11);
        const segMesh = new THREE.Mesh(segGeo, topMat);
        segMesh.position.set((t.x1 + t.x2) / 2, (t.y1 + t.y2) / 2, 0.09);
        segMesh.rotation.z = Math.atan2(dy, dx);
        state.connectionsGroup.add(segMesh);
      }
    }

    // Layer-transition Vias: full through-board barrel + crisp Top & Bottom transition collars
    const viaMat = new THREE.MeshBasicMaterial({ color: viaColor });
    const viaRingGeo = new THREE.RingGeometry(0.46, 0.88, 20);
    const viaRingMat = new THREE.MeshBasicMaterial({ color: viaColor, side: THREE.DoubleSide });
    for (const v of state.netsData.vias || []) {
      if (v.net !== activeNet) continue;
      const radius = Math.max(0.38, (v.d || 0.6) * 0.65);
      const viaGeo = new THREE.CylinderGeometry(radius, radius, 2.04, 14);
      viaGeo.rotateX(Math.PI / 2);
      const viaMesh = new THREE.Mesh(viaGeo, viaMat);
      viaMesh.position.set(v.x, v.y, -0.86);
      state.connectionsGroup.add(viaMesh);

      const topRing = new THREE.Mesh(viaRingGeo, viaRingMat);
      topRing.position.set(v.x, v.y, 0.16);
      const botRing = new THREE.Mesh(viaRingGeo, viaRingMat);
      botRing.position.set(v.x, v.y, -1.87);
      state.connectionsGroup.add(topRing, botRing);
    }

    // Net Endpoints + prominent marker on the explicitly selected pin (e.g. U1.7)
    const epSphereGeo = new THREE.SphereGeometry(0.19, 14, 14);
    const epRingGeo = new THREE.RingGeometry(0.29, 0.43, 24);
    const epMat = new THREE.MeshBasicMaterial({ color: topColor, toneMapped:false });
    const epRingMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });

    const selRingGeo = new THREE.RingGeometry(0.34, 0.47, 32);
    const selMat = new THREE.MeshBasicMaterial({ color: 0x10b981, side: THREE.DoubleSide });
    const beaconGeo = new THREE.CylinderGeometry(0.065, 0.065, 1.3, 10);
    beaconGeo.rotateX(Math.PI / 2);

    for (const ep of endpoints) {
      const isSelectedPin =
        ep.designator === comp.designator &&
        (!state.selectedPad3d || String(ep.padNumber) === String(state.selectedPad3d));

      const zTop = 0.19;
      const zBot = -1.88;
      const epZ = ep.side === 'B' ? zBot : zTop;

      const dot = new THREE.Mesh(epSphereGeo, isSelectedPin ? selMat : epMat);
      dot.position.set(ep.x, ep.y, epZ);
      state.connectionsGroup.add(dot);

      const ring = new THREE.Mesh(isSelectedPin ? selRingGeo : epRingGeo, isSelectedPin ? selMat : epRingMat);
      ring.position.set(ep.x, ep.y, epZ + (ep.side === 'B' ? -0.02 : 0.02));
      state.connectionsGroup.add(ring);

      if (isSelectedPin) {
        const beacon = new THREE.Mesh(beaconGeo, selMat);
        beacon.position.set(ep.x, ep.y, ep.side === 'B' ? zBot - 0.65 : zTop + 0.65);
        state.connectionsGroup.add(beacon);
      }
    }

    if (state.showFlylines3d) {
      const seenPeers = new Set();
      for (const ep of endpoints) {
        if (ep.designator === comp.designator || seenPeers.has(ep.designator)) continue;
        seenPeers.add(ep.designator);
        const p0 = new THREE.Vector3(comp.x, comp.y, 1.0);
        const p2 = new THREE.Vector3(ep.x, ep.y, 1.0);
        const mid = new THREE.Vector3((p0.x + p2.x) / 2, (p0.y + p2.y) / 2, Math.min(16, 3.0 + p0.distanceTo(p2) * 0.2));
        const curve = new THREE.QuadraticBezierCurve3(p0, mid, p2);
        const tubeGeo = new THREE.TubeGeometry(curve, 20, 0.14, 6, false);
        state.connectionsGroup.add(new THREE.Mesh(tubeGeo, new THREE.MeshBasicMaterial({ color: topColor, transparent: true, opacity: 0.85 })));
      }
    }
  }

  if(state.circuitNet&&activeNet){
    for(const ep of endpoints){
      const ring=new THREE.Mesh(new THREE.RingGeometry(0.65,0.91,32),new THREE.MeshBasicMaterial({
        color:ep.designator===comp.designator?0x33ffbb:0xffc43d,side:THREE.DoubleSide,toneMapped:false}))
      ring.position.set(ep.x,ep.y,ep.side==='B'?-1.91:0.23)
      state.connectionsGroup.add(ring)
    }
    for(const obj of state.connectionsGroup.children){
      obj.material.depthTest=false;obj.material.depthWrite=false;obj.material.transparent=true;obj.renderOrder=30
    }
  }
  // 3. Render unified inspector in standalone mode (embedded console renders in right drawer via event)
  renderStandaloneInspector();
}

function applyXray3d() {
  if (!state.modelGroup) return;
  state.modelGroup.traverse((c) => {
    if (c === state.connectionsGroup || c.parent === state.connectionsGroup) return;
    if (c.isMesh && c.material) {
      const mats = Array.isArray(c.material) ? c.material : [c.material];
      mats.forEach((m) => {
        const base = m.userData.baseBlend ??= {
          transparent: m.transparent, opacity: m.opacity, depthWrite: m.depthWrite,
        };
        m.transparent = state.xray3d || !!state.dimCircuit || base.transparent;
        m.opacity = state.xray3d ? 0.16 : state.dimCircuit?base.opacity*0.4:base.opacity;
        if (m.uniforms?.alpha) m.uniforms.alpha.value = m.opacity;
        m.depthWrite = !state.xray3d && !state.dimCircuit && base.depthWrite;
        m.needsUpdate = true;
      });
    }
  });
}

function setXray3d(enabled) {
  state.xray3d = Boolean(enabled);
  $('#btnXray3d')?.classList.toggle('active', state.xray3d);
  applyXray3d();
  if (state.selected3dComp) renderStandaloneInspector();
  emitSelectionEvent('inspector');
}

$('#btnXray3d').addEventListener('click', () => {
  setXray3d(!state.xray3d);
});
$('#btnFlylines3d').addEventListener('click', (e) => {
  state.showFlylines3d = !state.showFlylines3d;
  e.target.classList.toggle('active', state.showFlylines3d);
  if (state.selected3dComp) render3dHighlightAndInspector();
  closeMoreMenu();
});
$('#btnClear3dNet').addEventListener('click', () => clear3dSelection({ source: 'clear' }));
$('#btnSearch3d').addEventListener('click', () => {
  select3dComponent($('#search3dInput').value, { focus: true, source: 'search' });
});
$('#search3dInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    select3dComponent(e.target.value, { focus: true, source: 'search' });
  }
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeMoreMenu();
    if (state.activeTab === '3d') {
      clear3dSelection({ source: 'clear' });
    }
  }
});

// Expose stable viewer bridge for embedded console.js and verification
function resolveHighlighted3dComps() {
  const resolved = [];
  const seen = new Set();
  for (const raw of state.highlighted3dRefs || []) {
    const target = String(raw || '').trim().toUpperCase();
    if (!target) continue;
    let comp = state.catalog.get(target) || null;
    if (!comp) {
      for (const candidate of state.catalog.values()) {
        if (candidate.designator.toUpperCase() === target) { comp = candidate; break; }
      }
    }
    if (comp && !seen.has(comp.designator)) {
      seen.add(comp.designator);
      resolved.push(comp);
    }
  }
  state.highlighted3dComps = resolved;
  return resolved.map((comp) => comp.designator);
}

function setHighlighted3dComponents(designators) {
  const list = Array.isArray(designators) ? designators : [designators];
  state.highlighted3dRefs = list.map((value) => String(value || '').trim().toUpperCase()).filter(Boolean);
  return resolveHighlighted3dComps();
}

window.__hackflowsViewer = {
  async enableProbeGuide(enabled) {
    const group = state.modelGroup;
    const ticket = state.probeTicket = Symbol();
    state.probeOverlay?.dispose();
    state.probeOverlay = null;
    if (!enabled || !group || !new URLSearchParams(location.search).has('probes')) return;
    const testPoints = [...probePoints(state.bundle.pcbs[0]),...probePins(state.bundle.pcbs[0])];
    const gnd = testPoints.find(p=>p.id==='TP11'&&/^(G|GND)$/i.test(p.net)) || testPoints.find(p=>/^(G|GND)$/i.test(p.net));
    if(!gnd)throw Error('缺少可验证的地参考点');
    const {createProbeController} = await import('/probes/probe-controller.js');
    if (ticket !== state.probeTicket || group !== state.modelGroup) return;
    const layer = new THREE.Group();
    state.three.scene.add(layer);
    const controller = createProbeController({scene:layer, testPoints});
    controller.attachModel(group);
    let last = performance.now(), ref, ground, redChoice='', blackChoice=gnd.id, focus=controller.resolveMeta('TP4')?'TP4':testPoints[0]?.id;
    layer.visible=false;
    state.probeOverlay = {
      layer,
      choose(red,black) {
        redChoice=red;
        blackChoice=black;
        this.tick();
      },
      tick() {
        const now = performance.now();
        const part = state.selected3dComp?.designator;
        const pin = part+'.'+state.selectedPad3d;
        const selected = state.selectedPad3d && controller.resolveMeta(pin) ? pin : part;
        if (selected && controller.resolveMeta(selected)) focus=selected;
        const red=redChoice || focus, black=blackChoice || focus;
        if (ref !== red || ground !== black) {
          ref=red;
          ground=black;
          layer.visible = !!(controller.resolveMeta(red) && controller.resolveMeta(black));
          if (layer.visible) controller.showPair({redId:red, gndId:black});
        }
        if (layer.visible) controller.update({dt:Math.min(.1,(now-last)/1000),timeSec:now/1000});
        last = now;
      },
      present(){
        if(!layer.visible)throw Error('无法定位表笔')
        const a=controller.resolveWorldPos(ref),b=controller.resolveWorldPos(ground)
        const target = a.clone().lerp(b,.5)
        const close=a.distanceTo(b)<8;
        target.y+=close?2:6
        const fov=42
        const distance=Math.hypot(b.x-a.x,b.z-a.z)
        const direction=close&&distance>.01
          ? new THREE.Vector3(a.z-b.z,1.45*distance,b.x-a.x)
          : new THREE.Vector3(.27,.85,1)
        const pos = target.clone().addScaledVector(direction.normalize(),close?17:Math.max(54,a.distanceTo(b)*1.8+32))
        tweenCameraTo(target, pos, fov, 680)
      },
      getLabelAnchors: () => (layer.visible ? controller.getLabelAnchors() : null),
      getMeta: (spec) => controller.resolveMeta(spec),
      resolveWorldPos: (spec) => controller.resolveWorldPos(spec),
      get landed(){return layer.visible&&controller.getProgress()===1},
      get target() { return layer.visible ? {red:ref,black:ground} : null },
      dispose() { controller.dispose(); layer.removeFromParent(); }
    };
    state.probeOverlay.tick();
  },
  isCameraIdle: () => !state.cameraTween,
  setModelCallout: ({ ref = null, text = '', tone = 'active', durationMs = 0 } = {}) => {
    if (!text) {
      state.modelCallout = null;
      return;
    }
    state.modelCallout = {
      ref: ref || null,
      text: String(text),
      tone,
      expiresAt: durationMs > 0 ? performance.now() + durationMs : 0,
    };
  },
  clearModelCallout: () => { state.modelCallout = null; },
  setProbePoints: (red,black) => state.probeOverlay?.choose(red,black),
  getProbePoints:()=>[...probePoints(state.bundle?.pcbs?.[0]),...probePins(state.bundle?.pcbs?.[0])],
  presentProbes:()=>state.probeOverlay?.present(),
  probesLanded:()=>!!state.probeOverlay?.landed,
  getProbeTarget: () => state.probeOverlay?.target?.red || null,
  getProbePair: () => state.probeOverlay?.target || null,
  selectComponent: (des, opts = { focus: true }) => select3dComponent(des, opts),
  clearSelection: (opts = { source: 'clear' }) => clear3dSelection(opts),
  highlightComponents: (designators) => setHighlighted3dComponents(designators),
  clearHighlights: () => setHighlighted3dComponents([]),
  toggleNet: (net, pad = null) => toggle3dNet(net, pad),
  focusNet: (net) => focus3dOnNet(net),
  setCameraPreset: (preset) => setCameraPreset(preset),
  resetAll: () => resetAll3d(),
  setXray: (enabled) => setXray3d(enabled),
  setMaterialMode: (mode) => applyMaterialMode(mode),
  switchTab: (tabId) => switchTab(tabId),
  locateSchematic: (des) => getInspectorActions().onLocateSchematic(des),
  locatePcb: (des) => getInspectorActions().onLocatePcb(des),
  resize: () => resizeThree(),
  getInspectorPayload: () => getInspectorPayload(),
  getInspectorActions: () => getInspectorActions(),
  focusSelected: () => focus3dOnComponent(state.selected3dComp),
  getState: () => ({
    edaContext: {project:state.bundle?.manifest?.project?.uuid,pcb:state.bundle?.manifest?.pcbs?.[0]?.uuid,version:state.bundle?.manifest?.exportedAt},
    projectId: state.bundle?.id || '',
    projectName: state.bundle?.manifest?.project?.name || '',
    activeTab: state.activeTab,
    modelLoaded: state.modelLoaded,
    selectedDesignator: state.selected3dComp?.designator || null,
    highlightedDesignators: (state.highlighted3dComps || []).map((comp) => comp.designator),
    selectedPad: state.selectedPad3d || null,
    activeNet: state.activeNet3d || null,
    xray3d: state.xray3d,
    materialMode: state.materialMode,
    componentCount: state.catalog.size,
  }),
};

// ---------------- Schematic SVG Viewer ----------------
function applySchTransform() {
  const stage = $('#schStage');
  stage.style.transform = `translate(${state.schTx}px, ${state.schTy}px) scale(${state.schScale})`;
  $('#schZoomLabel').textContent = `${Math.round(state.schScale * 100)}%`;
}

function fitSchematic() {
  const vp = $('#schViewport');
  const svg = $('#schStage svg');
  if (!svg) return;
  const vb = svg.viewBox?.baseVal;
  const sw = (vb && vb.width) || svg.clientWidth || 1000;
  const sh = (vb && vb.height) || svg.clientHeight || 700;
  const vw = vp.clientWidth || 800;
  const vh = vp.clientHeight || 600;
  const scale = Math.min((vw - 24) / sw, (vh - 24) / sh);
  state.schScale = Math.max(0.05, scale);
  state.schTx = (vw - sw * state.schScale) / 2;
  state.schTy = (vh - sh * state.schScale) / 2;
  applySchTransform();
}

async function loadSchematicsFromBundle(bundle) {
  const sel = $('#schPageSelect');
  sel.innerHTML = '';
  const pages = [];
  for (const sch of bundle.manifest.schematics || []) {
    if (sch.svgExtracted && sch.svgExtracted.length > 0) {
      sch.svgExtracted.forEach((rel, idx) => {
        pages.push({ label: `${sch.name} (${idx + 1})`, url: `${bundle.baseUrl}/${rel}` });
      });
    } else if (sch.svg) {
      pages.push({ label: sch.name, url: `${bundle.baseUrl}/${sch.svg.name}` });
    }
  }
  pages.forEach((p, idx) => {
    const opt = document.createElement('option');
    opt.value = p.url;
    opt.textContent = p.label || `Page ${idx + 1}`;
    sel.appendChild(opt);
  });
  if (pages.length > 0) {
    await renderSchematicSvg(pages[0].url);
  } else {
    $('#schStage').innerHTML = '<p style="color:#333;padding:24px;">未找到导出的原理图 SVG</p>';
  }
}

async function renderSchematicSvg(url) {
  const res = await fetch(url);
  const svgText = await res.text();
  const stage = $('#schStage');
  stage.innerHTML = svgText;
  const svg = stage.querySelector('svg');
  if (svg) {
    if (!svg.getAttribute('width') && svg.viewBox?.baseVal?.width) {
      svg.setAttribute('width', svg.viewBox.baseVal.width);
      svg.setAttribute('height', svg.viewBox.baseVal.height);
    }
  }
  requestAnimationFrame(fitSchematic);
}

$('#schPageSelect').addEventListener('change', (e) => {
  if (e.target.value) renderSchematicSvg(e.target.value);
});

$('#btnSchFit').addEventListener('click', fitSchematic);
$('#btnSchZoomIn').addEventListener('click', () => {
  state.schScale *= 1.25;
  applySchTransform();
});
$('#btnSchZoomOut').addEventListener('click', () => {
  state.schScale /= 1.25;
  applySchTransform();
});

(() => {
  const vp = $('#schViewport');
  let dragging = false;
  let last = { x: 0, y: 0 };

  vp.addEventListener('mousedown', (e) => {
    dragging = true;
    last = { x: e.clientX, y: e.clientY };
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    state.schTx += e.clientX - last.x;
    state.schTy += e.clientY - last.y;
    last = { x: e.clientX, y: e.clientY };
    applySchTransform();
  });
  window.addEventListener('mouseup', () => { dragging = false; });

  vp.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = vp.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const nextScale = Math.min(20, Math.max(0.05, state.schScale * factor));
    const ratio = nextScale / state.schScale;
    state.schTx = mx - (mx - state.schTx) * ratio;
    state.schTy = my - (my - state.schTy) * ratio;
    state.schScale = nextScale;
    applySchTransform();
  }, { passive: false });
})();

function searchSchematic(query) {
  const stage = $('#schStage');
  stage.querySelectorAll('.sch-hl-box').forEach((el) => el.remove());
  const q = (query || '').trim().toUpperCase();
  if (!q) {
    $('#schMatchInfo').textContent = '';
    return;
  }
  const svg = stage.querySelector('svg');
  if (!svg) return;

  const texts = Array.from(svg.querySelectorAll('text, tspan'));
  const matches = texts.filter((t) => (t.textContent || '').trim().toUpperCase().includes(q));
  $('#schMatchInfo').textContent = matches.length ? `匹配 ${matches.length} 处` : '未找到匹配';

  if (matches.length === 0) return;

  const ns = 'http://www.w3.org/2000/svg';
  let firstRect = null;
  matches.slice(0, 20).forEach((el) => {
    try {
      const bb = el.getBBox();
      if (!bb || (bb.width === 0 && bb.height === 0)) return;
      const r = document.createElementNS(ns, 'rect');
      r.setAttribute('class', 'sch-hl-box sch-highlight-ring');
      r.setAttribute('x', bb.x - 10);
      r.setAttribute('y', bb.y - 10);
      r.setAttribute('width', bb.width + 20);
      r.setAttribute('height', bb.height + 20);
      r.setAttribute('rx', 6);
      svg.appendChild(r);
      if (!firstRect) firstRect = r;
    } catch {}
  });

  if (firstRect) {
    const vp = $('#schViewport');
    const bb = firstRect.getBBox();
    const cx = bb.x + bb.width / 2;
    const cy = bb.y + bb.height / 2;
    state.schScale = Math.max(state.schScale, 1.5);
    state.schTx = vp.clientWidth / 2 - cx * state.schScale;
    state.schTy = vp.clientHeight / 2 - cy * state.schScale;
    applySchTransform();
  }
}

$('#btnSchSearch').addEventListener('click', () => searchSchematic($('#schSearchInput').value));
$('#schSearchInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') searchSchematic(e.target.value);
});
$('#btnSchClear').addEventListener('click', () => {
  $('#schSearchInput').value = '';
  searchSchematic('');
});
$('#btnSchTheme').addEventListener('click', (e) => {
  const vp = $('#schViewport');
  const isDark = vp.classList.toggle('dark-sch');
  e.target.classList.toggle('active', isDark);
  e.target.textContent = isDark ? '浅色图纸' : '深色图纸';
});

// ---------------- PCB 2D Interactive Viewer ----------------
function parseMm(val) {
  if (val === undefined || val === null) return 0;
  const n = parseFloat(String(val).replace(/mm/i, '').trim());
  return Number.isFinite(n) ? n : 0;
}

function estimateFootprintSize(fp, pins) {
  const s = (fp || '').toUpperCase();
  const m = s.match(/L(\d+(?:\.\d+)?)-W(\d+(?:\.\d+)?)/);
  if (m) return { w: parseFloat(m[1]), h: parseFloat(m[2]) };
  if (s.includes('0402')) return { w: 1.0, h: 0.5 };
  if (s.includes('0603')) return { w: 1.6, h: 0.8 };
  if (s.includes('0805')) return { w: 2.0, h: 1.25 };
  if (s.includes('1206')) return { w: 3.2, h: 1.6 };
  const p = parseInt(pins, 10) || 2;
  if (p >= 20) return { w: 8, h: 8 };
  if (p >= 8) return { w: 5, h: 4 };
  return { w: 2.8, h: 2.0 };
}

function loadPcbFromBundle(bundle) {
  const pcb = (bundle.pcbs || [])[0];
  if (!pcb) return;

  $('#pcbInfoText').textContent = pcb.infoText || '无统计信息';

  const pdfLink = $('#linkPcbPdf');
  if (pcb.pdf) {
    pdfLink.href = `${bundle.baseUrl}/${pcb.pdf.name}`;
    pdfLink.classList.remove('hidden');
  } else {
    pdfLink.classList.add('hidden');
  }

  const ibomLink = $('#linkPcbIbom');
  if (pcb.ibom) {
    ibomLink.href = `${bundle.baseUrl}/${pcb.ibom.name}`;
    ibomLink.classList.remove('hidden');
  } else {
    ibomLink.classList.add('hidden');
  }

  const comps = (pcb.pnp || []).map((row) => {
    const x = parseMm(row['Mid X']);
    const y = parseMm(row['Mid Y']);
    const rot = parseFloat(row['Rotation'] || '0') || 0;
    const size = estimateFootprintSize(row['Footprint'], row['Pins']);
    return {
      designator: row['Designator'] || '',
      device: row['Device'] || row['Comment'] || '',
      footprint: row['Footprint'] || '',
      x,
      y,
      rot,
      layer: (row['Layer'] || 'T').toUpperCase().startsWith('B') ? 'B' : 'T',
      pins: row['Pins'] || '',
      smd: row['SMD'] || '',
      supplier: row['Supplier'] || '',
      datasheet: row['Datasheet'] || '',
      w: size.w,
      h: size.h,
    };
  });

  state.pcbComponents = comps;
  state.pcbGerberTopImg = null;
  state.pcbGerberBottomImg = null;
  state.pcbGerberMeta = pcb.gerberRender || null;

  if (pcb.gerberRender) {
    const loadSvgImg = (url, assign) => {
      const img = new Image();
      img.onload = () => {
        assign(img);
        drawPcb();
      };
      img.src = url;
    };
    if (pcb.gerberRender.topSvg) {
      loadSvgImg(`${bundle.baseUrl}/${pcb.gerberRender.topSvg}`, (img) => { state.pcbGerberTopImg = img; });
    }
    if (pcb.gerberRender.bottomSvg) {
      loadSvgImg(`${bundle.baseUrl}/${pcb.gerberRender.bottomSvg}`, (img) => { state.pcbGerberBottomImg = img; });
    }
  }

  // Try parsing board size from gerberRender or infoText
  let bw = pcb.gerberRender?.width || 100;
  let bh = pcb.gerberRender?.height || 80;
  if (!pcb.gerberRender) {
    const milMatch = (pcb.infoText || '').match(/(\d+(?:\.\d+)?)mil\s*x\s*(\d+(?:\.\d+)?)mil/i);
    if (milMatch) {
      bw = parseFloat(milMatch[1]) * 0.0254;
      bh = parseFloat(milMatch[2]) * 0.0254;
    } else if (comps.length > 0) {
      bw = Math.max(...comps.map((c) => c.x)) + 10;
      bh = Math.max(...comps.map((c) => c.y)) + 10;
    }
  }
  state.pcbBoardSize = { w: bw, h: bh };
  $('#pcbStatus').textContent = `${comps.length} 个元件 · 板尺寸 ${bw.toFixed(1)} × ${bh.toFixed(1)} mm${pcb.gerberRender ? ' · 真实 Gerber 图层' : ''}`;
  fitPcb();
}

function resizePcbCanvas() {
  const canvas = $('#pcbCanvas');
  const wrap = canvas.parentElement;
  canvas.width = wrap.clientWidth;
  canvas.height = wrap.clientHeight;
}

function fitPcb() {
  resizePcbCanvas();
  const canvas = $('#pcbCanvas');
  const { w, h } = state.pcbBoardSize;
  const scale = Math.min((canvas.width - 60) / Math.max(10, w), (canvas.height - 60) / Math.max(10, h));
  state.pcbCam.scale = Math.max(1, scale);
  state.pcbCam.ox = (canvas.width - w * state.pcbCam.scale) / 2;
  state.pcbCam.oy = (canvas.height + h * state.pcbCam.scale) / 2;
  drawPcb();
}

function drawPcb() {
  const canvas = $('#pcbCanvas');
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);

  const { scale, ox, oy } = state.pcbCam;
  const { w: bw, h: bh } = state.pcbBoardSize;

  // World (mm, Y-up) -> Screen (px, Y-down)
  const toSx = (x) => ox + x * scale;
  const toSy = (y) => oy - y * scale;

  const gerberImg = state.pcbLayerFilter === 'B' ? state.pcbGerberBottomImg : state.pcbGerberTopImg;
  const bx0 = toSx(0);
  const by0 = toSy(bh);

  if (gerberImg) {
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(gerberImg, bx0, by0, bw * scale, bh * scale);
  } else {
    ctx.fillStyle = '#0d261a';
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2;
    ctx.fillRect(bx0, by0, bw * scale, bh * scale);
    ctx.strokeRect(bx0, by0, bw * scale, bh * scale);
  }

  for (const c of state.pcbComponents) {
    if (c.layer !== state.pcbLayerFilter && state.pcbLayerFilter !== 'ALL') continue;
    const isSel = state.pcbSelected && state.pcbSelected.designator === c.designator;
    if (!state.pcbShowOverlay && !isSel) continue;

    const sx = toSx(state.pcbLayerFilter === 'B' ? (bw - c.x) : c.x);
    const sy = toSy(c.y);

    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate((-c.rot * Math.PI) / 180);

    const pw = Math.max(4, c.w * scale);
    const ph = Math.max(4, c.h * scale);

    ctx.fillStyle = isSel
      ? 'rgba(239, 68, 68, 0.45)'
      : gerberImg
        ? 'rgba(59, 130, 246, 0.12)'
        : 'rgba(16, 185, 129, 0.38)';
    ctx.strokeStyle = isSel ? '#ef4444' : gerberImg ? 'rgba(96, 165, 250, 0.55)' : '#34d399';
    ctx.lineWidth = isSel ? 2.5 : 1;
    ctx.fillRect(-pw / 2, -ph / 2, pw, ph);
    ctx.strokeRect(-pw / 2, -ph / 2, pw, ph);
    ctx.restore();

    if ((state.pcbShowOverlay && scale >= 4.5) || isSel) {
      ctx.fillStyle = isSel ? '#fca5a5' : 'rgba(241, 245, 249, 0.9)';
      ctx.font = `${isSel ? 'bold ' : ''}${Math.min(13, Math.max(9, scale * 1.3))}px Consolas, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(c.designator, sx, sy);
    }
  }
}

function selectPcbComponent(c) {
  state.pcbSelected = c;
  drawPcb();
  if (!c) return;
  const dsLink = c.datasheet
    ? `<a href="${c.datasheet}" target="_blank" style="color:#60a5fa;">查看数据手册 ↗</a>`
    : '无';
  $('#pcbComponentDetail').innerHTML = `
    <div style="font-size:14px;font-weight:700;color:#34d399;margin-bottom:6px;">${c.designator}</div>
    <div><strong>器件:</strong> ${c.device}</div>
    <div><strong>封装:</strong> ${c.footprint}</div>
    <div><strong>层 / 旋转:</strong> ${c.layer === 'T' ? '顶层 (Top)' : '底层 (Bottom)'} · ${c.rot}°</div>
    <div><strong>坐标 (mm):</strong> X=${c.x.toFixed(2)}, Y=${c.y.toFixed(2)}</div>
    <div><strong>引脚数 / SMD:</strong> ${c.pins} / ${c.smd}</div>
    <div><strong>手册:</strong> ${dsLink}</div>
    <div style="margin-top:8px;display:flex;gap:6px;">
      <button class="btn btn-sm" id="btnCrossSch">📐 在原理图中定位</button>
      <button class="btn btn-sm" id="btnCross3d">🧊 3D 视图</button>
    </div>
  `;
  $('#btnCrossSch')?.addEventListener('click', () => {
    switchTab('sch');
    $('#schSearchInput').value = c.designator;
    searchSchematic(c.designator);
  });
  $('#btnCross3d')?.addEventListener('click', () => {
    switchTab('3d');
    select3dComponent(c.designator, { focus: true });
  });
}

(() => {
  const canvas = $('#pcbCanvas');
  let dragging = false;
  let moved = false;
  let last = { x: 0, y: 0 };

  canvas.addEventListener('mousedown', (e) => {
    dragging = true;
    moved = false;
    last = { x: e.clientX, y: e.clientY };
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - last.x;
    const dy = e.clientY - last.y;
    if (Math.hypot(dx, dy) > 2) moved = true;
    state.pcbCam.ox += dx;
    state.pcbCam.oy += dy;
    last = { x: e.clientX, y: e.clientY };
    drawPcb();
  });
  window.addEventListener('mouseup', (e) => {
    if (dragging && !moved && e.target === canvas) {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const wx = (sx - state.pcbCam.ox) / state.pcbCam.scale;
      const wy = (state.pcbCam.oy - sy) / state.pcbCam.scale;
      let hit = null;
      let bestDist = Infinity;
      for (const c of state.pcbComponents) {
        if (state.pcbLayerFilter !== 'ALL' && c.layer !== state.pcbLayerFilter) continue;
        const d = Math.hypot(wx - c.x, wy - c.y);
        if (d <= Math.max(c.w, c.h, 2) * 0.7 && d < bestDist) {
          bestDist = d;
          hit = c;
        }
      }
      selectPcbComponent(hit);
    }
    dragging = false;
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const nextScale = Math.min(80, Math.max(0.8, state.pcbCam.scale * factor));
    const ratio = nextScale / state.pcbCam.scale;
    state.pcbCam.ox = mx - (mx - state.pcbCam.ox) * ratio;
    state.pcbCam.oy = my - (my - state.pcbCam.oy) * ratio;
    state.pcbCam.scale = nextScale;
    drawPcb();
  }, { passive: false });
})();

$$('[data-layer]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.pcbLayerFilter = btn.dataset.layer;
    $$('[data-layer]').forEach((b) => b.classList.toggle('active', b === btn));
    drawPcb();
  });
});
$('#chkPcbOverlay').addEventListener('change', (e) => {
  state.pcbShowOverlay = e.target.checked;
  drawPcb();
});
$('#btnPcbFit').addEventListener('click', fitPcb);

function focusPcbDesignator(q) {
  const target = (q || '').trim().toUpperCase();
  if (!target) return;
  const comp = state.pcbComponents.find((c) => c.designator.toUpperCase() === target)
    || state.pcbComponents.find((c) => c.designator.toUpperCase().includes(target));
  if (comp) {
    const canvas = $('#pcbCanvas');
    state.pcbCam.scale = Math.max(state.pcbCam.scale, 10);
    state.pcbCam.ox = canvas.width / 2 - comp.x * state.pcbCam.scale;
    state.pcbCam.oy = canvas.height / 2 + comp.y * state.pcbCam.scale;
    selectPcbComponent(comp);
  }
}
$('#btnPcbSearch').addEventListener('click', () => focusPcbDesignator($('#pcbSearchInput').value));
$('#pcbSearchInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') focusPcbDesignator(e.target.value);
});

// ---------------- BOM & Files ----------------
function formatBytes(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function renderBomTable(rows, filter = '') {
  const q = filter.trim().toUpperCase();
  const filtered = q
    ? rows.filter((r) => Object.values(r).some((v) => String(v).toUpperCase().includes(q)))
    : rows;

  const thead = $('#bomTable thead');
  const tbody = $('#bomTable tbody');
  if (rows.length === 0) {
    thead.innerHTML = '';
    tbody.innerHTML = '<tr><td>暂无 BOM 数据</td></tr>';
    $('#bomCount').textContent = '0 条';
    return;
  }

  const cols = Object.keys(rows[0]);
  thead.innerHTML = `<tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr>`;
  tbody.innerHTML = filtered.map((r, idx) => `
    <tr data-idx="${idx}">
      ${cols.map((c) => `<td>${r[c] ?? ''}</td>`).join('')}
    </tr>
  `).join('');

  $('#bomCount').textContent = `显示 ${filtered.length} / ${rows.length} 条`;

  tbody.querySelectorAll('tr').forEach((tr) => {
    tr.addEventListener('click', () => {
      const row = filtered[Number(tr.dataset.idx)];
      const firstDes = (row.Designator || '').split(',')[0].trim();
      if (firstDes) {
        switchTab('pcb');
        $('#pcbSearchInput').value = firstDes;
        focusPcbDesignator(firstDes);
      }
    });
  });
}

function loadBomAndFilesFromBundle(bundle) {
  const bom = (bundle.pcbs?.[0]?.bom) || [];
  state.bomRows = bom;
  renderBomTable(bom, '');

  const list = $('#filesList');
  list.innerHTML = '';
  for (const f of bundle.manifest.files || []) {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = `${bundle.baseUrl}/${f.name}`;
    a.download = f.name;
    a.textContent = f.name;
    const sz = document.createElement('span');
    sz.className = 'file-size';
    sz.textContent = formatBytes(f.size);
    li.appendChild(a);
    li.appendChild(sz);
    list.appendChild(li);
  }
}

$('#bomSearchInput').addEventListener('input', (e) => {
  renderBomTable(state.bomRows || [], e.target.value);
});

// Boot
const activeMode = new URLSearchParams(location.search).get('bundle') === 'active';
refreshProjects(activeMode ? 'active' : undefined);
