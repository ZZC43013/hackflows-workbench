import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createProbeController } from './probe-controller.js';
import { buildTutorialSteps, buildCustomStep, clampStepIndex } from './tutorial-steps.js';

const $ = (id) => document.getElementById(id);

const host = $('threeCanvasHost');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b111a);

const initW = Math.max(1, host.clientWidth);
const initH = Math.max(1, host.clientHeight);
const camera = new THREE.PerspectiveCamera(40, initW / initH, 0.1, 2000);
camera.position.set(22, 76, 86);

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(initW, initH);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.96;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
host.appendChild(renderer.domElement);

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.45;

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.49;

scene.add(new THREE.HemisphereLight(0xf1f5f9, 0x1e293b, 0.62));
scene.add(new THREE.AmbientLight(0xffffff, 0.28));

const keyLight = new THREE.DirectionalLight(0xffffff, 1.15);
keyLight.position.set(60, 125, 80);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.camera.near = 10;
keyLight.shadow.camera.far = 320;
keyLight.shadow.camera.left = -75;
keyLight.shadow.camera.right = 75;
keyLight.shadow.camera.top = 75;
keyLight.shadow.camera.bottom = -75;
keyLight.shadow.bias = -0.0005;
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0xc7dcff, 0.45);
fillLight.position.set(-80, 60, -70);
scene.add(fillLight);

const grid = new THREE.GridHelper(180, 18, 0x26354a, 0x16202e);
grid.position.y = -3.4;
scene.add(grid);

const tpMarkersGroup = new THREE.Group();
tpMarkersGroup.name = 'tp-hotspots';
scene.add(tpMarkersGroup);

const raycaster = new THREE.Raycaster();

let probeCtrl = null;

const appState = {
  tutorialData: null,
  coreSteps: [],
  activeStep: null,
  activeStepIndex: 0,
  modelLoaded: false,
  modelGroup: null,
  tpHitMeshes: [],
  xray: false,
  showCable: true,
  animSpeed: 1.0,
  autoPlay: false,
  autoPlayHold: 0,
  lastPhase: 'idle',
  camGoalPos: null,
  camGoalTarget: null,
  originalOpacityMap: new Map(),
  liveState: null,
  meterState: null,
  sseConnected: false,
  selectedCompRef: 'U5',
  selectedPinId: null,
  voiceListening: false,
};

controls.addEventListener('start', () => {
  appState.camGoalPos = null;
  appState.camGoalTarget = null;
});

function resize() {
  const w = Math.max(1, host.clientWidth);
  const h = Math.max(1, host.clientHeight);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
}
window.addEventListener('resize', resize);
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(resize).observe(host);
}

function setCameraGoal(pos, target) {
  appState.camGoalPos = pos.clone();
  appState.camGoalTarget = target.clone();
}

function focusCameraOnPoints(points) {
  const valid = points.filter(Boolean);
  if (valid.length === 0) return;
  const sum = valid.reduce((acc, p) => acc.add(p), new THREE.Vector3());
  const mid = sum.multiplyScalar(1 / valid.length);
  let maxSpan = 18;
  for (let i = 0; i < valid.length; i++) {
    for (let j = i + 1; j < valid.length; j++) {
      maxSpan = Math.max(maxSpan, valid[i].distanceTo(valid[j]));
    }
  }
  const aspectFactor = Math.max(1, 1.15 / Math.max(0.55, camera.aspect));
  const dist = Math.min(138, Math.max(48, maxSpan * 1.65 * aspectFactor));
  setCameraGoal(
    new THREE.Vector3(mid.x + dist * 0.22, mid.y + dist * 0.88, mid.z + dist * 0.92),
    new THREE.Vector3(mid.x, mid.y + 4, mid.z),
  );
}

function focusCameraOnStep(step = appState.activeStep) {
  if (!appState.modelLoaded || !probeCtrl) return;
  if (appState.liveState?.mode === 'live') {
    const ls = appState.liveState;
    focusCameraOnPoints([
      ls.current?.redId ? probeCtrl.resolveWorldPos(ls.current.redId) : null,
      ls.current?.gndId ? probeCtrl.resolveWorldPos(ls.current.gndId) : null,
      ls.target?.redId ? probeCtrl.resolveWorldPos(ls.target.redId) : null,
      ls.target?.gndId ? probeCtrl.resolveWorldPos(ls.target.gndId) : null,
    ]);
    return;
  }
  if (!step) return;
  focusCameraOnPoints([
    probeCtrl.resolveWorldPos(step.targetId),
    probeCtrl.resolveWorldPos(step.gndId),
  ]);
}

function setCameraOverview() {
  setCameraGoal(new THREE.Vector3(10, 78, 92), new THREE.Vector3(0, 4, -8));
}

function setCameraTop() {
  setCameraGoal(new THREE.Vector3(0, 118, 8), new THREE.Vector3(0, 0, -4));
}

function setXray(enabled) {
  appState.xray = Boolean(enabled);
  $('btnXray').classList.toggle('active', appState.xray);
  if (!appState.modelGroup) return;
  appState.modelGroup.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    for (const m of [].concat(obj.material)) {
      if (!appState.originalOpacityMap.has(m)) {
        appState.originalOpacityMap.set(m, { transparent: m.transparent, opacity: m.opacity });
      }
      const orig = appState.originalOpacityMap.get(m);
      if (appState.xray) {
        m.transparent = true;
        m.opacity = 0.42;
      } else {
        m.transparent = orig.transparent;
        m.opacity = orig.opacity;
      }
      m.needsUpdate = true;
    }
  });
}

function buildTpHotspots() {
  while (tpMarkersGroup.children.length > 0) {
    const child = tpMarkersGroup.children.pop();
    child.geometry?.dispose();
    if (child.material) for (const m of [].concat(child.material)) m.dispose();
  }
  appState.tpHitMeshes = [];

  for (const tp of appState.tutorialData.testPoints) {
    const pos = probeCtrl.resolveWorldPos(tp.id);
    if (!pos) continue;
    const discGeo = new THREE.CylinderGeometry(2.1, 2.1, 0.35, 24);
    const isGnd = tp.net === 'G';
    const discMat = new THREE.MeshBasicMaterial({
      color: isGnd ? 0x94a3b8 : 0xfbbf24,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
    });
    const disc = new THREE.Mesh(discGeo, discMat);
    disc.position.set(pos.x, pos.y + 0.12, pos.z);
    disc.userData.tpId = tp.id;
    tpMarkersGroup.add(disc);
    appState.tpHitMeshes.push(disc);
  }
}

const ALIGN_LABELS = {
  idle: '等待指令',
  matched: '✓ 已就位（当前 = 目标）',
  move_required: '→ 请按虚影移到目标',
  gnd_mismatch: '⚠ 黑表笔参考地不一致',
  target_only: 'AI 指向目标测点',
  current_only: '仅显示当前位置',
};

function renderLivePanel(ls) {
  if (!ls) return;
  const alignEl = $('alignmentBadge');
  alignEl.className = `align-pill ${ls.alignment || 'idle'}`;
  alignEl.textContent = ls.mode === 'live' ? (ALIGN_LABELS[ls.alignment] || ls.alignment) : '教程模式';
  $('liveSource').textContent = `来源: ${ls.source || 'init'} · #${ls.seq ?? 0}`;
  $('liveCurrentRed').textContent = ls.current?.redId ? `红: ${ls.current.redLabel || ls.current.redId}` : '未确认';
  $('liveCurrentGnd').textContent = `黑表笔: ${ls.current?.gndLabel || ls.current?.gndId || '—'}`;
  $('liveTargetRed').textContent = ls.target?.redId ? `红: ${ls.target.redLabel || ls.target.redId}` : '—';
  $('liveTargetGnd').textContent = `黑表笔: ${ls.target?.gndLabel || ls.target?.gndId || '—'}`;

  if (ls.instruction) {
    $('liveInstruction').textContent = ls.instruction + (ls.expected ? `（预期: ${ls.expected}）` : '');
  } else if (ls.mode === 'live' && ls.alignment === 'move_required') {
    $('liveInstruction').textContent = `请将红表笔从 ${ls.current.redId} 移动到青色虚影目标 ${ls.target.redId}。`;
  } else if (ls.mode === 'live' && ls.alignment === 'matched') {
    $('liveInstruction').textContent = `红黑表笔已就位（${ls.current.redId} / ${ls.current.gndId}），可读取仪表值。`;
  }
  $('btnConfirmMoved').disabled = !(ls.mode === 'live' && ls.target && ls.alignment !== 'matched');
  const warnEl = $('meterWarnBanner');
  if (warnEl) {
    const needMove = ls.mode === 'live' && ls.target && ls.alignment !== 'matched';
    warnEl.classList.toggle('hidden', !needMove);
    if (needMove) {
      warnEl.textContent = `表笔未就位 — 请先按虚影移动到 ${ls.target.redLabel || ls.target.redId}，再点击确认或说“好了”自动记录 DM40A 读数。`;
    }
  }
}

function renderMeterPanel(ms) {
  if (!ms) return;
  appState.meterState = ms;
  const freshBadge = $('meterFreshBadge');
  if (!ms.latest) {
    freshBadge.className = 'sse-pill offline';
    freshBadge.textContent = '无读数';
    $('meterValue').textContent = '—';
    $('meterSourceTag').textContent = '等待 DM40A 或开启模拟';
  } else {
    freshBadge.className = `sse-pill ${ms.fresh ? 'online' : 'offline'}`;
    freshBadge.textContent = ms.fresh ? '读数有效' : '读数已过期';
    $('meterValue').textContent = `${ms.latest.value} ${ms.latest.unit}`;
    $('meterModeTag').textContent = ms.latest.mode || 'DC V';
    $('meterSourceTag').textContent = ms.latest.source || 'dm40a';
  }

  const simBtn = $('btnToggleMeterSim');
  simBtn.textContent = ms.simActive ? '停止模拟' : '开启模拟';
  simBtn.classList.toggle('active', Boolean(ms.simActive));

  $('recordCountLabel').textContent = `已确认记录 (${ms.recordCount || 0})`;
  const listEl = $('recordsList');
  if (!ms.records || ms.records.length === 0) {
    listEl.innerHTML = '<div class="records-empty">暂无确认记录。先开启 DM40A 模拟（或接入真机流），再点击“确认已移到目标”。</div>';
    return;
  }
  listEl.innerHTML = ms.records.map((r) => (
    `<div class="record-row">
      <span class="rec-id">${r.id}</span>
      <span class="rec-tp" title="${r.readingSource} · ${r.confirmSource}">${r.redId} / ${r.gndId}</span>
      <span class="rec-val">${r.value} ${r.unit}</span>
    </div>`
  )).join('');
}

function applyLiveState(ls, { animateCamera = true } = {}) {
  appState.liveState = ls;
  renderLivePanel(ls);
  if (!appState.modelLoaded || !probeCtrl || ls.mode !== 'live') return;

  appState.autoPlay = false;
  updateAutoPlayButton();

  const pts = probeCtrl.showLiveState(ls);
  for (const mesh of appState.tpHitMeshes) {
    const id = mesh.userData.tpId;
    if (ls.target?.redId === id) {
      mesh.material.color.setHex(0x53e3c4);
      mesh.material.opacity = 0.72;
    } else if (ls.current?.redId === id) {
      mesh.material.color.setHex(0xef4444);
      mesh.material.opacity = 0.68;
    } else if (ls.target?.gndId === id || ls.current?.gndId === id) {
      mesh.material.color.setHex(0x94a3b8);
      mesh.material.opacity = 0.56;
    } else {
      mesh.material.color.setHex(0xfbbf24);
      mesh.material.opacity = 0.16;
    }
  }
  if (animateCamera && pts.length > 0) focusCameraOnPoints(pts);
}

function updateProbeLabels() {
  const redEl = $('labelRed');
  const blackEl = $('labelBlack');
  const tgtRedEl = $('labelTargetRed');
  const tgtBlackEl = $('labelTargetBlack');
  if (!appState.modelLoaded || !probeCtrl) {
    for (const el of [redEl, blackEl, tgtRedEl, tgtBlackEl]) el.classList.add('hidden');
    return;
  }

  const anchors = probeCtrl.getLabelAnchors();
  const projectToScreen = (worldPos, el, text) => {
    const p = worldPos.clone().project(camera);
    if (p.z < -1 || p.z > 1) {
      el.classList.add('hidden');
      return;
    }
    const x = (p.x * 0.5 + 0.5) * host.clientWidth;
    const y = (-p.y * 0.5 + 0.5) * host.clientHeight;
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.querySelector('.txt').textContent = text;
    el.classList.remove('hidden');
  };

  const ls = appState.liveState;
  if (ls?.mode === 'live') {
    if (anchors.redVisible && ls.current?.redId) {
      const prefix = ls.redMatched ? '已就位 · 红 ' : '目前 · 红 ';
      projectToScreen(anchors.redPos, redEl, `${prefix}${ls.current.redLabel || ls.current.redId}`);
    } else {
      redEl.classList.add('hidden');
    }
    if (anchors.blackVisible && ls.current?.gndId) {
      projectToScreen(anchors.blackPos, blackEl, `目前 · 黑 ${ls.current.gndLabel || ls.current.gndId}`);
    } else {
      blackEl.classList.add('hidden');
    }
    if (anchors.targetRedVisible && ls.target?.redId) {
      projectToScreen(anchors.targetRedPos, tgtRedEl, `目标 · 红 ${ls.target.redLabel || ls.target.redId}`);
    } else {
      tgtRedEl.classList.add('hidden');
    }
    if (anchors.targetBlackVisible && ls.target?.gndId) {
      projectToScreen(anchors.targetBlackPos, tgtBlackEl, `目标 · 黑 ${ls.target.gndLabel || ls.target.gndId}`);
    } else {
      tgtBlackEl.classList.add('hidden');
    }
    return;
  }

  tgtRedEl.classList.add('hidden');
  tgtBlackEl.classList.add('hidden');
  if (!appState.activeStep) {
    redEl.classList.add('hidden');
    blackEl.classList.add('hidden');
    return;
  }
  const step = appState.activeStep;
  projectToScreen(anchors.redPos, redEl, `红表笔 · ${step.targetId} (${step.target.net || '—'})`);
  projectToScreen(anchors.blackPos, blackEl, `黑表笔 · ${step.gndId} (${step.gnd.net || '—'})`);
}

function renderPanel() {
  const step = appState.activeStep;
  if (!step) return;

  const isCustom = Boolean(step.custom);
  const total = appState.coreSteps.length;
  $('stepBadge').textContent = step.badge;
  $('progressText').textContent = isCustom ? (step.target?.kind === 'pin' ? '器件引脚' : '自由点测') : `${step.index + 1} / ${total}`;
  $('progressFill').style.width = isCustom ? '100%' : `${((step.index + 1) / total) * 100}%`;
  $('stepTitle').textContent = step.title;
  $('stepAction').textContent = step.action;
  $('redTargetTitle').textContent = `${step.targetId} · ${step.target.net || 'NC'}`;
  $('redTargetMeta').textContent = `(${Number(step.target.x_mm).toFixed(2)}, ${Number(step.target.y_mm).toFixed(2)}) mm · ${step.target.side || 'Top'}`;
  $('blackTargetTitle').textContent = `${step.gndId} · ${step.gnd.net || 'GND'}`;
  $('blackTargetMeta').textContent = `(${Number(step.gnd.x_mm).toFixed(2)}, ${Number(step.gnd.y_mm).toFixed(2)}) mm · ${step.gnd.side || 'Top'}`;
  $('meterMode').textContent = step.meterMode;
  $('expectedVal').textContent = `${step.target.expected}（设计预期）`;
  $('conditionVal').textContent = step.target.condition;
  $('stepTip').textContent = step.tip;
  $('stepSafety').textContent = step.safety;

  $('btnPrev').disabled = !isCustom && appState.activeStepIndex <= 0;
  $('btnNext').disabled = !isCustom && appState.activeStepIndex >= total - 1;

  document.querySelectorAll('#coreStepsList .step-item').forEach((btn) => {
    btn.classList.toggle('active', !isCustom && btn.dataset.stepId === step.id);
  });
  document.querySelectorAll('#allTpGrid .tp-chip').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tpId === step.targetId);
    btn.classList.toggle('gnd', btn.dataset.tpId === step.gndId);
  });

  for (const mesh of appState.tpHitMeshes) {
    const id = mesh.userData.tpId;
    if (id === step.targetId) {
      mesh.material.color.setHex(0xef4444);
      mesh.material.opacity = 0.65;
    } else if (id === step.gndId) {
      mesh.material.color.setHex(0x94a3b8);
      mesh.material.opacity = 0.58;
    } else {
      mesh.material.color.setHex(0xfbbf24);
      mesh.material.opacity = 0.2;
    }
  }
}

function playStep(step, { animateCamera = true, fromCurrent = true } = {}) {
  if (!step || !probeCtrl) return;
  if (appState.liveState?.mode === 'live') {
    appState.liveState = { ...appState.liveState, mode: 'tutorial', alignment: 'idle' };
    renderLivePanel(appState.liveState);
  }
  appState.activeStep = step;
  const pts = probeCtrl.showPair({ redId: step.targetId, gndId: step.gndId, fromCurrent });
  appState.autoPlayHold = 0;
  if (animateCamera && pts.length > 0) focusCameraOnPoints(pts);
  renderPanel();
}

function goToCoreStep(index, opts = {}) {
  const clamped = clampStepIndex(index, appState.coreSteps.length);
  appState.activeStepIndex = clamped;
  playStep(appState.coreSteps[clamped], opts);
}

function jumpToTarget(spec) {
  const coreIdx = appState.coreSteps.findIndex((s) => s.targetId === spec);
  if (coreIdx >= 0) {
    goToCoreStep(coreIdx);
    return;
  }
  const meta = probeCtrl?.resolveMeta(spec);
  if (!meta) return;
  if (meta.kind === 'tp') {
    const custom = buildCustomStep(meta.id, appState.tutorialData.testPoints);
    if (custom) playStep(custom);
    return;
  }
  // Component pin direct measurement!
  const gndMeta = probeCtrl.resolveMeta('TP11') || appState.tutorialData.testPoints[0];
  playStep({
    id: `pin-${meta.id}`,
    title: `器件引脚测量 · ${meta.id}`,
    badge: `器件直测 · ${meta.ref}`,
    targetId: meta.id,
    gndId: gndMeta.id,
    meterMode: 'DC V / 逻辑观察（细表笔尖）',
    action: `黑表笔接 ${gndMeta.id}（${gndMeta.net || 'GND'}），红表笔轻触元器件 ${meta.ref} 第 ${meta.pin} 脚（网络 ${meta.net || 'NC'}）。`,
    tip: `已通过 pcb_nets 精确坐标定位到焊盘中心 (${Number(meta.x_mm).toFixed(2)}, ${Number(meta.y_mm).toFixed(2)}) mm。`,
    safety: 'IC 引脚间距较小（如 LQFP48 仅 0.5mm），建议优先使用对应测试点或细针表笔防止短路。',
    target: meta,
    gnd: gndMeta,
    custom: true,
  });
}

function renderComponentPins(ref) {
  appState.selectedCompRef = ref;
  const comp = (appState.tutorialData?.components || []).find((c) => c.ref === ref);
  const gridEl = $('pinGrid');
  gridEl.innerHTML = '';
  if (!comp) return;
  $('compPinMeta').textContent = `${comp.ref}${comp.model ? ` · ${comp.model}` : ''} · 共 ${comp.pinCount} 个引脚`;
  const firstPin = comp.defaultPinId || comp.pins?.[0]?.id || null;
  if (!comp.pins?.some((p) => p.id === appState.selectedPinId)) {
    appState.selectedPinId = firstPin;
  }
  for (const pin of comp.pins || []) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pin-chip' + (pin.id === appState.selectedPinId ? ' active' : '');
    btn.dataset.pinId = pin.id;
    btn.innerHTML = `<strong>${pin.pin}</strong><small>${pin.net || 'NC'}</small>`;
    btn.addEventListener('click', () => {
      appState.selectedPinId = pin.id;
      gridEl.querySelectorAll('.pin-chip').forEach((b) => b.classList.toggle('active', b.dataset.pinId === pin.id));
      appState.autoPlay = false;
      updateAutoPlayButton();
      jumpToTarget(pin.id);
    });
    gridEl.appendChild(btn);
  }
}

function populateLists() {
  const coreList = $('coreStepsList');
  coreList.innerHTML = '';
  appState.coreSteps.forEach((step, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'step-item';
    btn.dataset.stepId = step.id;
    btn.innerHTML = `<span>${idx + 1}. ${step.title}</span><span class="tp-tag">${step.targetId}</span>`;
    btn.addEventListener('click', () => {
      appState.autoPlay = false;
      updateAutoPlayButton();
      goToCoreStep(idx);
    });
    coreList.appendChild(btn);
  });

  const compSelect = $('compSelect');
  compSelect.innerHTML = '';
  for (const c of appState.tutorialData.components || []) {
    const label = `${c.ref}${c.model ? ` · ${c.model}` : ''} (${c.pinCount}脚)`;
    compSelect.add(new Option(label, c.ref));
  }
  const defaultComp = (appState.tutorialData.components || []).find((c) => c.ref === 'U5') ? 'U5' : appState.tutorialData.components?.[0]?.ref;
  if (defaultComp) {
    compSelect.value = defaultComp;
    renderComponentPins(defaultComp);
  }
  compSelect.addEventListener('change', (e) => renderComponentPins(e.target.value));

  const gridEl = $('allTpGrid');
  gridEl.innerHTML = '';
  for (const tp of appState.tutorialData.testPoints) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tp-chip';
    btn.dataset.tpId = tp.id;
    btn.innerHTML = `<strong>${tp.id}</strong><small>${tp.net || '—'}</small>`;
    btn.addEventListener('click', () => {
      appState.autoPlay = false;
      updateAutoPlayButton();
      jumpToTarget(tp.id);
    });
    gridEl.appendChild(btn);
  }
}

function updateAutoPlayButton() {
  const btn = $('btnAutoPlay');
  btn.textContent = appState.autoPlay ? '⏸ 暂停自动演示' : '▶ 自动演示全部步骤';
  btn.classList.toggle('active', appState.autoPlay);
}

async function sendProbeCommand(payload) {
  const res = await fetch('/api/probe-command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.state;
}

const simQueue = [
  {
    action: 'set_both',
    current: { redId: 'TP1', gndId: 'TP11' },
    target: { redId: 'U5.5', gndId: 'TP11' },
    instruction: 'AI 建议直接测量 LDO 输出：将红表笔从 TP1 移到 U5 第 5 脚（V / 3.3V）。',
    expected: '约 3.3V',
    source: 'ai-demo',
  },
  {
    action: 'set_both',
    current: { redId: 'U5.5', gndId: 'TP11' },
    target: { redId: 'U1.1', gndId: 'TP11' },
    instruction: 'AI 排查 MCU 供电：将红表笔从 U5.5 移到 STM32（U1）第 1 脚 VDD。',
    expected: '约 3.3V（细针测量）',
    source: 'ai-demo',
  },
  {
    action: 'set_both',
    current: { redId: 'TP4', gndId: 'TP11' },
    target: { redId: 'SW1.1', gndId: 'SW1.2' },
    instruction: 'AI 排查按键回路：黑表笔接 SW1.2（GND），红表笔测 SW1.1（KEY）。',
    expected: '松开高 / 按下拉低',
    source: 'ai-demo',
  },
  {
    action: 'set_both',
    current: { redId: 'TP1', gndId: 'TP11' },
    target: { redId: 'TP4', gndId: 'TP11' },
    instruction: 'AI 检测到无心跳：请保持黑表笔在 TP11，把红表笔从 TP1 移到 TP4（RST）。',
    expected: '约 3.3V',
    source: 'ai-demo',
  },
];
let simIdx = 0;

$('btnPinAsTarget').addEventListener('click', () => {
  const targetPin = appState.selectedPinId || appState.selectedCompRef;
  if (!targetPin) return;
  const curRed = appState.liveState?.current?.redId || appState.activeStep?.targetId || 'TP11';
  const curGnd = appState.liveState?.current?.gndId || 'TP11';
  sendProbeCommand({
    action: 'set_both',
    current: { redId: curRed, gndId: curGnd },
    target: { redId: targetPin, gndId: 'TP11' },
    instruction: `已将元器件引脚 ${targetPin} 设为目标测量位置，请沿虚线移动红表笔。`,
    source: 'component-picker',
  }).catch((err) => {
    $('liveInstruction').textContent = `派单失败: ${err.message}`;
  });
});

async function triggerConfirm(source = 'operator-ui') {
  try {
    const res = await fetch('/api/probe-command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'confirm_current', source }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (data.measurement?.recorded && data.measurement.record) {
      const r = data.measurement.record;
      $('voiceStatusLine').textContent = `✓ 已自动落库 ${r.id}：${r.redId} = ${r.value} ${r.unit}（${r.readingSource}）`;
    } else if (data.measurement?.reason === 'no_reading') {
      $('voiceStatusLine').textContent = '⚠ 已确认就位，但当前无 DM40A 读数，未记录。请先开启模拟或接入仪表。';
    } else if (data.measurement?.reason === 'stale_reading') {
      $('voiceStatusLine').textContent = '⚠ 已确认就位，但读数已过期（>5s），未记录。';
    }
  } catch (err) {
    $('voiceStatusLine').textContent = `确认失败: ${err.message}`;
  }
}

$('btnConfirmMoved').addEventListener('click', () => triggerConfirm('operator-ui'));

$('btnToggleMeterSim').addEventListener('click', async () => {
  const active = Boolean(appState.meterState?.simActive);
  const preset = $('meterSimPreset').value || 'normal';
  const res = await fetch('/api/meter/sim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: !active, preset }),
  }).then((r) => r.json());
  if (res.meter) renderMeterPanel(res.meter);
});

$('meterSimPreset').addEventListener('change', async (e) => {
  if (!appState.meterState?.simActive) return;
  const res = await fetch('/api/meter/sim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, preset: e.target.value }),
  }).then((r) => r.json());
  if (res.meter) renderMeterPanel(res.meter);
});

$('btnExportRecords').addEventListener('click', async () => {
  const data = await fetch('/api/measurements').then((r) => r.json());
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `hackflows-measurements-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

$('btnClearRecords').addEventListener('click', async () => {
  const res = await fetch('/api/measurements', { method: 'DELETE' }).then((r) => r.json());
  if (res.meter) renderMeterPanel(res.meter);
});

// Hands-free Voice Confirmation (Web Speech API, no camera required)
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
let voiceRec = null;
const CONFIRM_KEYWORDS = ['好了', '放好了', '已就位', '就位', '确认', '记录', '读数', '测完了'];

$('btnVoiceConfirm').addEventListener('click', () => {
  if (!SpeechRec) {
    $('voiceStatusLine').textContent = '当前浏览器不支持 SpeechRecognition，可直接使用「确认已移到目标」按钮。';
    return;
  }
  if (appState.voiceListening && voiceRec) {
    voiceRec.stop();
    return;
  }
  voiceRec = new SpeechRec();
  voiceRec.lang = 'zh-CN';
  voiceRec.continuous = true;
  voiceRec.interimResults = false;
  voiceRec.onstart = () => {
    appState.voiceListening = true;
    $('btnVoiceConfirm').classList.add('active');
    $('btnVoiceConfirm').textContent = '🎙 监听中…';
    $('voiceStatusLine').textContent = '正在监听：说“好了 / 放好了 / 已就位 / 确认”即自动落库。';
  };
  voiceRec.onresult = (event) => {
    const idx = event.results.length - 1;
    const text = String(event.results[idx]?.[0]?.transcript || '').trim();
    if (!text) return;
    $('voiceStatusLine').textContent = `识别到: “${text}”`;
    if (CONFIRM_KEYWORDS.some((kw) => text.includes(kw))) {
      triggerConfirm(`voice:${text}`);
    }
  };
  voiceRec.onerror = (e) => {
    $('voiceStatusLine').textContent = `语音提示: ${e.error || '麦克风不可用'}`;
  };
  voiceRec.onend = () => {
    appState.voiceListening = false;
    $('btnVoiceConfirm').classList.remove('active');
    $('btnVoiceConfirm').textContent = '🎤 语音确认';
  };
  voiceRec.start();
});

$('btnSimAiDispatch').addEventListener('click', () => {
  const payload = simQueue[simIdx % simQueue.length];
  simIdx += 1;
  sendProbeCommand(payload).catch((err) => {
    $('liveInstruction').textContent = `模拟派单失败: ${err.message}`;
  });
});

$('btnCopyCurl').addEventListener('click', async () => {
  const url = `${location.origin}/api/probe-command`;
  const curl = `curl -X POST "${url}" -H "Content-Type: application/json" -d "{\\"action\\":\\"set_both\\",\\"current\\":{\\"redId\\":\\"TP1\\",\\"gndId\\":\\"TP11\\"},\\"target\\":{\\"redId\\":\\"U5.5\\",\\"gndId\\":\\"TP11\\"},\\"instruction\\":\\"请把红表笔移到 U5 第5脚测3.3V\\",\\"source\\":\\"ai-agent\\"}"`;
  try {
    await navigator.clipboard.writeText(curl);
    $('btnCopyCurl').textContent = '已复制';
    setTimeout(() => { $('btnCopyCurl').textContent = '复制 curl'; }, 1400);
  } catch {
    $('liveInstruction').textContent = curl;
  }
});

function connectProbeStream() {
  const badge = $('sseBadge');
  const es = new EventSource('/api/probe-stream');
  es.addEventListener('open', () => {
    appState.sseConnected = true;
    badge.className = 'sse-pill online';
    badge.textContent = 'SSE 实时已连接';
  });
  es.addEventListener('probe', (evt) => {
    try {
      const snap = JSON.parse(evt.data);
      applyLiveState(snap, { animateCamera: snap.mode === 'live' });
    } catch {}
  });
  es.addEventListener('meter', (evt) => {
    try {
      renderMeterPanel(JSON.parse(evt.data));
    } catch {}
  });
  es.addEventListener('error', () => {
    appState.sseConnected = false;
    badge.className = 'sse-pill offline';
    badge.textContent = 'SSE 重连中…';
  });
}

$('btnPrev').addEventListener('click', () => {
  appState.autoPlay = false;
  updateAutoPlayButton();
  goToCoreStep(appState.activeStepIndex - 1);
});
$('btnNext').addEventListener('click', () => {
  appState.autoPlay = false;
  updateAutoPlayButton();
  goToCoreStep(appState.activeStepIndex + 1);
});
$('btnReplay').addEventListener('click', () => {
  if (appState.liveState?.mode === 'live') {
    applyLiveState(appState.liveState, { animateCamera: false });
  } else if (appState.activeStep) {
    playStep(appState.activeStep, { animateCamera: false, fromCurrent: false });
  }
});
$('btnCamFocus').addEventListener('click', () => focusCameraOnStep());
$('btnCamOverview').addEventListener('click', setCameraOverview);
$('btnCamTop').addEventListener('click', setCameraTop);
$('btnXray').addEventListener('click', () => setXray(!appState.xray));
$('btnToggleCable').addEventListener('click', () => {
  appState.showCable = !appState.showCable;
  $('btnToggleCable').classList.toggle('active', appState.showCable);
  probeCtrl?.setShowCable(appState.showCable);
});
$('speedSelect').addEventListener('change', (e) => {
  appState.animSpeed = Number(e.target.value) || 1.0;
});
$('btnAutoPlay').addEventListener('click', () => {
  appState.autoPlay = !appState.autoPlay;
  updateAutoPlayButton();
  if (appState.autoPlay && (probeCtrl?.getProgress() ?? 1) >= 1) {
    goToCoreStep((appState.activeStepIndex + 1) % appState.coreSteps.length);
  }
});

window.addEventListener('keydown', (e) => {
  if (e.target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
  if (e.key === 'ArrowRight') {
    appState.autoPlay = false;
    updateAutoPlayButton();
    goToCoreStep(appState.activeStepIndex + 1);
  } else if (e.key === 'ArrowLeft') {
    appState.autoPlay = false;
    updateAutoPlayButton();
    goToCoreStep(appState.activeStepIndex - 1);
  } else if (e.key === ' ') {
    e.preventDefault();
    $('btnReplay').click();
  } else if (e.key.toLowerCase() === 'r') {
    setCameraOverview();
  }
});

let pointerDownPos = { x: 0, y: 0 };
renderer.domElement.addEventListener('pointerdown', (e) => {
  pointerDownPos = { x: e.clientX, y: e.clientY };
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (e.button !== 0 || Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y) > 4) return;
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(ndc, camera);
  const hits = raycaster.intersectObjects(appState.tpHitMeshes, false);
  if (hits.length > 0 && hits[0].object.userData.tpId) {
    appState.autoPlay = false;
    updateAutoPlayButton();
    jumpToTarget(hits[0].object.userData.tpId);
  }
});

async function init() {
  try {
    const data = await fetch('/api/tutorial-data').then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    });
    appState.tutorialData = data;
    appState.coreSteps = buildTutorialSteps(data.testPoints);

    probeCtrl = createProbeController({
      scene,
      testPoints: data.testPoints,
      components: data.components || [],
    });

    $('boardBadge').textContent = `${data.boardId} · ${data.components?.length || 0} 器件`;
    $('statusText').textContent = '正在加载 3D PCB 模型…';
    populateLists();
    connectProbeStream();

    const mtlLoader = new MTLLoader();
    mtlLoader.load(
      data.model.mtlUrl,
      (materials) => {
        materials.preload();
        const objLoader = new OBJLoader();
        objLoader.setMaterials(materials);
        objLoader.load(
          data.model.objUrl,
          (group) => {
            group.traverse((obj) => {
              if (obj.isMesh) {
                obj.castShadow = true;
                obj.receiveShadow = true;
              }
            });
            group.rotation.x = -Math.PI / 2;
            group.updateMatrixWorld(true);

            const box = new THREE.Box3().setFromObject(group);
            const size = box.getSize(new THREE.Vector3());
            const center = box.getCenter(new THREE.Vector3());
            group.position.sub(center);
            group.position.y += size.y / 2;
            group.updateMatrixWorld(true);

            appState.modelGroup = group;
            scene.add(group);
            probeCtrl.attachModel(group, 4.6);
            const box2 = new THREE.Box3().setFromObject(group);
            grid.position.y = box2.min.y - 0.3;

            buildTpHotspots();
            appState.modelLoaded = true;
            $('statusText').textContent = `3D 就绪 · ${data.components?.length || 0} 器件 / ${data.testPoints.length} 测点`;
            if (appState.liveState?.mode === 'live') {
              applyLiveState(appState.liveState, { animateCamera: true });
            } else {
              goToCoreStep(0, { animateCamera: true, fromCurrent: false });
            }
          },
          undefined,
          (err) => {
            $('statusText').textContent = `OBJ 加载失败: ${err.message || err}`;
          },
        );
      },
      undefined,
      (err) => {
        $('statusText').textContent = `MTL 加载失败: ${err.message || err}`;
      },
    );
  } catch (err) {
    $('statusText').textContent = `初始化失败: ${err.message}`;
  }
}

const PHASE_LABELS = {
  approach: '表笔移动中…',
  hover: '悬停对准测点',
  descend: '正在落笔接触…',
  contact: '已接触测量点',
  idle: '等待模型',
};

let prevTime = performance.now();
function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.05, (now - prevTime) / 1000);
  prevTime = now;

  if (appState.modelLoaded && probeCtrl) {
    const res = probeCtrl.update({ dt, timeSec: now / 1000, speed: appState.animSpeed });
    if (res.phase !== appState.lastPhase) {
      appState.lastPhase = res.phase;
      $('phaseBadge').textContent = appState.liveState?.mode === 'live'
        ? `AI 实时 · ${PHASE_LABELS[res.phase] || res.phase}`
        : (PHASE_LABELS[res.phase] || res.phase);
    }
    if (res.animProgress >= 1 && appState.autoPlay && appState.liveState?.mode !== 'live') {
      appState.autoPlayHold += dt;
      if (appState.autoPlayHold >= 1.9) {
        goToCoreStep((appState.activeStepIndex + 1) % appState.coreSteps.length);
      }
    }
  }

  if (appState.camGoalPos && appState.camGoalTarget) {
    const k = 1 - Math.exp(-5.5 * dt);
    camera.position.lerp(appState.camGoalPos, k);
    controls.target.lerp(appState.camGoalTarget, k);
    if (camera.position.distanceTo(appState.camGoalPos) < 0.15 && controls.target.distanceTo(appState.camGoalTarget) < 0.15) {
      appState.camGoalPos = null;
      appState.camGoalTarget = null;
    }
  }

  controls.update();
  renderer.render(scene, camera);
  updateProbeLabels();
}

requestAnimationFrame(animate);
init();

window.__probeTutorial = {
  getState: () => ({
    modelLoaded: appState.modelLoaded,
    mode: appState.liveState?.mode || 'tutorial',
    sseConnected: appState.sseConnected,
    alignment: appState.liveState?.alignment || 'idle',
    current: appState.liveState?.current || null,
    target: appState.liveState?.target || null,
    componentCount: appState.tutorialData?.components?.length || 0,
    tpCount: appState.tutorialData?.testPoints?.length || 0,
    selectedCompRef: appState.selectedCompRef,
    selectedPinId: appState.selectedPinId,
    phase: appState.lastPhase,
  }),
  goToCoreStep,
  jumpToTarget,
  sendProbeCommand,
  setXray,
  setCameraOverview,
  setCameraTop,
};
