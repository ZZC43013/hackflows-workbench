import { createWorkbenchSyncController } from '/component-model.js';
import { renderInspectorContent } from '/inspector-ui.js';

const el = (id) => document.getElementById(id);
const put = (id, text) => {
  const node = el(id);
  if (node) node.textContent = text;
};

const viewer = el('viewer');
const ref = el('ref');
const inspectorHost = el('consoleInspector');

const { parts } = await fetch('/console-board.json').then((r) => r.json());
const tpEntries = Object.entries(parts)
  .filter(([id]) => /^TP\d+$/.test(id))
  .sort((a, b) => Number(a[0].slice(2)) - Number(b[0].slice(2)));

for (const [id, p] of tpEntries) {
  ref.add(new Option(`${id}  ·  ${p.net}`, id));
}

const sync = createWorkbenchSyncController({
  testPointIds: tpEntries.map(([id]) => id),
  referenceProject: window.hfLiveReference === false ? '__non_reference__' : 'hackflows',
});

// Meter state (never restarted when switching drawer tabs or selecting components)
let source = null;
let timer = null;
let timeout = null;
let latest = null;
let samples = [];
let kind = '';
let selectedAt = 0;
let historyCount = 0;
let activeDrawerTab = 'component';
let viewerBoundWindow = null;

function getViewerBridge() {
  try {
    return viewer.contentWindow?.__hackflowsViewer || null;
  } catch {
    return null;
  }
}

function canSaveCurrentReading() {
  const targetId = sync.getState().meterTarget;
  return Boolean(
    targetId &&
    latest &&
    latest.timestamp * 1000 > selectedAt &&
    Date.now() - latest.timestamp * 1000 <= 5000,
  );
}

function updateSaveButtons() {
  const canSave = canSaveCurrentReading();
  const saveBtn = el('save');
  if (saveBtn) {
    saveBtn.disabled = !canSave;
    saveBtn.textContent = source ? '确认表笔位置并记录实测' : '确认记录当前模拟读数';
  }
  const inlineBtn = inspectorHost?.querySelector('[data-action="inline-confirm-tp"]');
  if (inlineBtn) {
    inlineBtn.disabled = !canSave;
    inlineBtn.textContent = source ? '确认表笔位置并记录实测' : '确认记录当前模拟读数';
  }
}

function updateTargetBox() {
  const st = sync.getState();
  const id = st.meterTarget;
  ref.value = id;

  const isRefProj = sync.isReferenceProject();
  ref.disabled = !isRefProj;
  put('tpBoardLabel', isRefProj ? 'Hackflows V0.6 · 设计预期（非实测）' : '非本板工程 · 已禁用旧板预期');

  const p = isRefProj && id ? parts[id] : null;
  if (!isRefProj && (st.projectName || st.projectId)) {
    put('target', `当前工程为 ${st.projectName || st.projectId}，不得沿用 Hackflows V0.6 测点预期。`);
  } else if (p) {
    put(
      'target',
      `${id} · 网络 ${p.net} · 器件中心 (${p.x_mm}, ${p.y_mm}) mm\n条件：${p.condition}\n设计预期：${p.expected}（仅设计参考，非实测，不可据此判定 F2 故障）`,
    );
  } else {
    put('target', '选点仅作定位，不会自动判定表笔位置。');
  }
}

function updateBadges() {
  const st = sync.getState();
  const compBadge = el('badgeComponent');
  if (compBadge) {
    compBadge.textContent = st.designator || '';
    compBadge.classList.toggle('empty', !st.designator);
  }
  const tpBadge = el('badgeTestpoint');
  if (tpBadge) {
    tpBadge.textContent = st.meterTarget || '';
    tpBadge.classList.toggle('empty', !st.meterTarget);
  }
  const histBadge = el('badgeHistory');
  if (histBadge) {
    histBadge.textContent = historyCount > 0 ? String(historyCount) : '';
    histBadge.classList.toggle('empty', historyCount === 0);
  }
  const clearBtn = el('btnConsoleClear');
  if (clearBtn) {
    clearBtn.classList.toggle('hidden', !st.designator && !st.activeNet);
  }
}

function renderConsoleInspector() {
  const bridge = getViewerBridge();
  if (!bridge) return;
  const payload = bridge.getInspectorPayload();
  const actions = bridge.getInspectorActions();
  const isSelectedTp = Boolean(payload.component?.testPoint && sync.getState().meterTarget === payload.component.designator);

  renderInspectorContent(
    inspectorHost,
    {
      ...payload,
      meterContext: isSelectedTp
        ? {
            active: Boolean(source || timer),
            isLive: Boolean(source),
            latest,
            canSave: canSaveCurrentReading(),
            onSave: saveConfirmedRecord,
          }
        : null,
    },
    {
      ...actions,
      onLocateSchematic: (des) => {
        setViewTab('sch');
        actions.onLocateSchematic(des);
      },
      onLocatePcb: (des) => {
        setViewTab('pcb');
        actions.onLocatePcb(des);
      },
    },
  );
}

// ---------------- Top View Navigation (Merged into Console Header) ----------------
function setViewTab(tabId) {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.viewTab === tabId);
  });
  const bridge = getViewerBridge();
  if (bridge && bridge.getState().activeTab !== tabId) {
    bridge.switchTab(tabId);
  }
}

document.querySelectorAll('.nav-tab').forEach((btn) => {
  btn.addEventListener('click', () => setViewTab(btn.dataset.viewTab));
});

// ---------------- Bottom Drawer Tabs (Never Restart Meter Stream) ----------------
function setDrawerTab(tabId) {
  const res = tabId === 'cam-io'
    ? { activeTab: tabId }
    : sync.setDrawerTab(tabId);
  activeDrawerTab = res.activeTab;
  document.querySelectorAll('.drawer-tab').forEach((btn) => {
    const active = btn.dataset.drawer === activeDrawerTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.drawer-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `panel-${activeDrawerTab}`);
  });
  const scroller = el('drawerScroll');
  if (scroller) scroller.scrollTop = 0;
  if (activeDrawerTab === 'cam-io') refreshCamIo();
}

document.querySelectorAll('.drawer-tab').forEach((btn) => {
  btn.addEventListener('click', () => setDrawerTab(btn.dataset.drawer));
});

let camIoBusy = false;
let camIoOnline = false;
let camIoCapabilities = null;

function setCamIoButtons() {
  const gpio = camIoCapabilities?.gpio?.find((item) => item.pin === 'A6');
  const canWrite = camIoOnline && Boolean(gpio?.write_allowed) && !camIoBusy;
  el('camIoRefresh').disabled = camIoBusy;
  el('camIoSet0').disabled = !canWrite;
  el('camIoSet1').disabled = !canWrite;
}

function formatCamIoTime(tsMs) {
  return Number.isFinite(tsMs)
    ? new Date(tsMs).toLocaleTimeString('zh-CN', { hour12: false })
    : '时间未知';
}

async function fetchCamIo(path, options = {}) {
  const response = await fetch(path, { cache: 'no-store', ...options });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`设备代理返回了无效响应（HTTP ${response.status}）`);
  }
  if (!response.ok) {
    const error = payload?.error;
    throw new Error(typeof error === 'string' ? error : error?.message || `请求失败（HTTP ${response.status}）`);
  }
  return payload;
}

function clearCamIoLiveState(message) {
  camIoOnline = false;
  camIoCapabilities = null;
  el('camIoBadge').classList.remove('live');
  put('camIoBadge', '连接失败');
  put('camIoDevice', '设备状态未知');
  put('camIoLevel', '电平未知');
  put('camIoUartDevices', '设备节点：未获取');
  put('camIoUartNotice', '能力数据已清除，尚未连接设备。');
  put('camIoI2cBuses', '总线：未获取');
  put('camIoSpiDevices', '设备节点：未获取');
  put('camIoMeta', '未取得当前设备的实时能力数据。');
  put('camIoReceipt', '当前没有可确认的 A6 电平回读。');
  el('camIoReceipt').classList.remove('live');
  put('camIoError', message);
  setCamIoButtons();
}

async function refreshCamIo() {
  if (camIoBusy) return;
  camIoBusy = true;
  put('camIoBadge', '正在查询');
  el('camIoBadge').classList.remove('live');
  setCamIoButtons();
  try {
    const [healthReply, capabilityReply] = await Promise.all([
      fetchCamIo('/api/cam-io/health'),
      fetchCamIo('/api/cam-io/capabilities'),
    ]);
    const health = healthReply.data;
    const capabilities = capabilityReply.data;
    if (health?.status !== 'ok' || !capabilities) throw new Error('设备响应缺少健康状态或能力数据');

    camIoOnline = true;
    camIoCapabilities = capabilities;
    el('camIoBadge').classList.add('live');
    put('camIoBadge', '设备在线 · live');
    put('camIoDevice', `${health.device || 'CAM'} · ${health.backend || '设备服务'}`);

    const uart = capabilities.uart || {};
    const i2c = capabilities.i2c || {};
    const spi = capabilities.spi || {};
    put('camIoUartDevices', `设备节点：${Array.isArray(uart.devices) ? uart.devices.join('、') : '不可用'}`);
    const reserved = uart.reserved || {};
    const uart4 = Array.isArray(reserved.UART4) ? reserved.UART4.join('、') : 'A21、A22';
    put('camIoUartNotice', `UART4：${uart4} 由 ${reserved.owner || '设备系统'} 占用；外设连接未确认，控制未启用。`);
    put('camIoI2cBuses', `总线：${Array.isArray(i2c.buses) ? i2c.buses.join('、') : '不可用'}；未扫描设备`);
    put('camIoSpiDevices', `设备节点：${Array.isArray(spi.devices) && spi.devices.length ? spi.devices.join('、') : '未发现'}`);
    put('camIoMeta', `source: ${capabilityReply.source || 'unknown'} · seq: ${capabilityReply.seq ?? '—'} · ${formatCamIoTime(capabilityReply.ts_ms)}`);
    put('camIoError', '');
  } catch (error) {
    clearCamIoLiveState(error.message || '无法连接 CAM IO 服务。');
  } finally {
    camIoBusy = false;
    setCamIoButtons();
  }
}

async function setCamIoA6(level) {
  if (camIoBusy || !camIoOnline) return;
  camIoBusy = true;
  put('camIoError', '');
  put('camIoReceipt', `正在请求 A6 = ${level}…`);
  el('camIoReceipt').classList.remove('live');
  setCamIoButtons();
  try {
    const reply = await fetchCamIo('/api/cam-io/gpio/A6', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level }),
    });
    const result = reply.data || {};
    if (Number.isInteger(result.level)) put('camIoLevel', `回读电平 ${result.level}`);
    const receipt = `请求 ${level} · 回读 ${result.level ?? '未知'} · ${result.verified ? 'verified' : '未验证'}\nsource: ${reply.source || 'unknown'} · seq: ${reply.seq ?? '—'} · ${formatCamIoTime(reply.ts_ms)}\nrequest_id: ${reply.request_id || '—'}`;
    put('camIoReceipt', receipt);
    el('camIoReceipt').classList.toggle('live', reply.source === 'live' && result.verified === true);
    if (result.verified !== true) put('camIoError', '设备没有确认该电平；请检查回执后再操作。');
  } catch (error) {
    put('camIoLevel', '电平未知');
    put('camIoReceipt', '本次操作没有获得有效回读。');
    el('camIoReceipt').classList.remove('live');
    put('camIoError', error.message || 'A6 操作失败。');
  } finally {
    camIoBusy = false;
    setCamIoButtons();
  }
}

el('camIoRefresh').addEventListener('click', refreshCamIo);
el('camIoSet0').addEventListener('click', () => setCamIoA6(0));
el('camIoSet1').addEventListener('click', () => setCamIoA6(1));

el('btnConsoleClear').addEventListener('click', () => {
  getViewerBridge()?.clearSelection({ source: 'clear' });
});

// ---------------- Viewer <-> Console Event Sync (Zero DOM Parsing, Loop-Free) ----------------
function handleViewerSelectionEvent(detail) {
  const res = sync.applyViewerEvent(detail);
  const projLabel = detail?.projectName || detail?.projectId || '未加载工程';
  put('projectPill', projLabel);

  if (res.meterTargetChanged) {
    selectedAt = Date.now();
  }
  updateTargetBox();
  updateBadges();
  renderConsoleInspector();
  updateSaveButtons();
}

function mountViewerBridge() {
  let win;
  try {
    win = viewer.contentWindow;
  } catch {
    return;
  }
  if (!win || win === viewerBoundWindow) return;
  const bridge = getViewerBridge();
  if (!bridge) return;

  viewerBoundWindow = win;
  win.addEventListener('hackflows:selection-change', (e) => handleViewerSelectionEvent(e.detail));
  win.addEventListener('hackflows:tab-change', (e) => {
    const tabId = e.detail?.tabId;
    if (tabId) {
      document.querySelectorAll('.nav-tab').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.viewTab === tabId);
      });
    }
  });
  win.addEventListener('hackflows:model-loaded', (e) => {
    const st = bridge.getState();
    handleViewerSelectionEvent({
      eventId: 0,
      source: 'project-reset',
      projectId: e.detail?.projectId || st.projectId,
      projectName: e.detail?.projectName || st.projectName,
      designator: st.selectedDesignator,
      selectedPad: st.selectedPad,
      activeNet: st.activeNet,
    });
  });

  // Initial sync from viewer state
  const st = bridge.getState();
  handleViewerSelectionEvent({
    eventId: 0,
    source: 'inspector',
    projectId: st.projectId,
    projectName: st.projectName,
    designator: st.selectedDesignator,
    selectedPad: st.selectedPad,
    activeNet: st.activeNet,
  });
}

viewer.addEventListener('load', mountViewerBridge);
// Also handle postMessage fallback if iframe finishes booting before load listener
window.addEventListener('message', (e) => {
  if (e.origin !== window.location.origin) return;
  if (e.data?.type === 'hackflows:selection-change') {
    if (!viewerBoundWindow) mountViewerBridge();
    handleViewerSelectionEvent(e.data.detail);
  }
});
mountViewerBridge();

// Testpoint dropdown -> Viewer (loop-free via sync controller)
ref.addEventListener('change', () => {
  const res = sync.requestMeterTarget(ref.value);
  if (res.action === 'blocked_project') {
    updateTargetBox();
    put('target', res.message);
    return;
  }
  if (res.action === 'noop') return;

  selectedAt = Date.now();
  updateTargetBox();
  updateBadges();
  updateSaveButtons();
  setViewTab('3d');

  const bridge = getViewerBridge();
  if (!bridge) return;
  if (res.action === 'clear') {
    bridge.clearSelection({ source: 'meter' });
  } else if (res.action === 'select' && res.designator) {
    bridge.selectComponent(res.designator, { focus: true, source: 'meter' });
  }
});

// Keyboard Escape in outer console also clears selection
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    getViewerBridge()?.clearSelection({ source: 'clear' });
  }
});

// ---------------- PineaCAM WebRTC Page ----------------
const camFrame = el('camFrame');
const camUrl = el('camUrl');
let camConnectTimeout = null;
let camGeneration = 0;
let camLocalPlayer = false;

window.addEventListener('message', (event) => {
  if (event.origin !== window.location.origin || event.data?.type !== 'hackflows:cam-status') return;
  put('camBadge', event.data.live ? '实时画面' : event.data.failed ? '连接失败' : '连接中');
  put('camStatus', event.data.message || '等待设备视频帧…');
  if (event.data.failed) put('camError', event.data.message || 'WebRTC 视频连接失败。');
});

try {
  camUrl.value = localStorage.getItem('hackflows.cam.url') || '';
} catch {}

function stopCam(message = '未连接') {
  camGeneration += 1;
  clearTimeout(camConnectTimeout);
  camConnectTimeout = null;
  camFrame.onload = null;
  camFrame.onerror = null;
  camFrame.removeAttribute('src');
  camFrame.hidden = true;
  camLocalPlayer = false;
  el('camPlaceholder').hidden = false;
  el('camDisconnect').disabled = true;
  el('camConnect').disabled = false;
  put('camBadge', message === '未连接' ? '未连接' : '已断开');
  put('camStatus', message);
  put('camError', '');
}

function connectCam() {
  const raw = camUrl.value.trim();
  let url;
  try {
    url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('只支持不含账号密码的 HTTP(S) 地址。');
    }
  } catch (error) {
    put('camBadge', '地址无效');
    put('camStatus', '请粘贴设备程序打印的 WebRTC 页面地址。');
    put('camError', error.message || '请输入有效的 HTTP(S) URL。');
    return;
  }

  stopCam('正在打开设备视频页面…');
  const generation = camGeneration;
  put('camBadge', '连接中');
  put('camError', '');
  el('camConnect').disabled = true;
  el('camDisconnect').disabled = false;
  camFrame.hidden = false;
  el('camPlaceholder').hidden = true;
  camFrame.onload = () => {
    if (generation !== camGeneration) return;
    clearTimeout(camConnectTimeout);
    camConnectTimeout = null;
    el('camConnect').disabled = false;
    if (camLocalPlayer) return;
    put('camBadge', '页面已载入');
    put('camStatus', `播放页已载入 · ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}。请确认画面持续更新；此状态不代表视频帧已验证。`);
  };
  camFrame.onerror = () => {
    if (generation !== camGeneration) return;
    stopCam('页面加载失败');
    put('camError', '检查设备地址、网络可达性及设备端嵌入策略。');
  };
  camConnectTimeout = setTimeout(() => {
    if (generation !== camGeneration) return;
    stopCam('连接超时');
    put('camError', '设备页面未在 20 秒内加载；确认设备流仍运行后重试。');
  }, 20000);
  try {
    localStorage.setItem('hackflows.cam.url', url.href);
  } catch {}
  const ipHost = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(url.hostname);
  camLocalPlayer = url.port === '8000' && ipHost;
  if (camLocalPlayer) {
    const playerUrl = new URL('/cam-player.html', window.location.origin);
    playerUrl.searchParams.set('host', url.hostname);
    put('camStatus', '播放器已载入，正在建立设备 WebRTC 连接…');
    camFrame.src = playerUrl.href;
  } else {
    camFrame.src = url.href;
  }
}

el('camConnect').addEventListener('click', connectCam);
el('camDisconnect').addEventListener('click', () => stopCam('已断开'));
camUrl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') connectCam();
});

// ---------------- DM40A Meter Stream & Demo Simulation ----------------
function resetMeterDisplay() {
  samples = [];
  latest = null;
  kind = '';
  for (const [k, v] of Object.entries({
    reading: '—',
    unit: '',
    time: '',
    mode: '等待数据',
    low: '最低 —',
    high: '最高 —',
  })) {
    put(k, v);
  }
  el('trace')?.setAttribute('points', '');
  updateSaveButtons();
}

function stopMeter(reason) {
  if(source&&reason)window.dispatchEvent(new CustomEvent('hf-meter',{detail:{kind:'error',source:'live',data:{reason}}}))
  source?.close();
  source = null;
  clearInterval(timer);
  timer = null;
  clearTimeout(timeout);
  resetMeterDisplay();
  put('tag', '未连接');
  el('tag')?.classList.remove('live');
  put('live', '连接仪表');
  put('demo', '模拟读数');
  put('message', reason || '已停止采样。');
  renderConsoleInspector();
}

function handleSample(d) {
  window.dispatchEvent(new CustomEvent('hf-meter',{detail:{kind:'sample',source:source?'live':'mock',data:d}}))
  if (!d.ok || !Number.isFinite(d.value) || !Number.isFinite(d.timestamp)) {
    return stopMeter(d.error || '无有效读数');
  }
  if (source && Math.abs(Date.now() - d.timestamp * 1000) > 5000) {
    return stopMeter('仪表数据已过期。');
  }
  const k = `${d.mode} ${d.unit}`;
  if (k !== kind) {
    resetMeterDisplay();
    kind = k;
  }
  latest = d;
  samples.push(d.value);
  if (samples.length > 60) samples.shift();
  const lo = Math.min(...samples);
  const hi = Math.max(...samples);
  put('tag', source ? '实时连接' : '模拟数据');
  el('tag')?.classList.toggle('live', Boolean(source));
  put('reading', String(d.value));
  put('unit', d.unit);
  put('mode', d.mode);
  put('time', new Date(d.timestamp * 1000).toLocaleTimeString('zh-CN', { hour12: false }));
  put('low', `最低 ${lo}`);
  put('high', `最高 ${hi}`);
  el('trace')?.setAttribute(
    'points',
    samples
      .map((n, i) => [300 - ((samples.length - i - 1) * 300) / 59, hi === lo ? 50 : 92 - (84 * (n - lo)) / (hi - lo)].join(','))
      .join(' '),
  );
  updateSaveButtons();

  // Keep inline meter value fresh in TP card without recreating the DOM on every tick
  const tpMeas = inspectorHost?.querySelector('.tp-measured');
  if (tpMeas && sync.getState().meterTarget) {
    const modeTag = source ? '当前仪表实时读数（待确认归属）' : '当前为模拟读数（仅演示，非实测）';
    tpMeas.textContent = `${modeTag}：${d.value} ${d.unit}`;
  }

  if (source) {
    put('message', '只读采样中，请确认表笔位置后再手动记录。');
    clearTimeout(timeout);
    timeout = setTimeout(() => stopMeter('数据超时，请重新连接。'), 5000);
  }
}

function saveConfirmedRecord() {
  const targetId = sync.getState().meterTarget;
  if(!canSaveCurrentReading())return;
  if (!targetId || !latest || Date.now() - latest.timestamp * 1000 > 5000) return;

  const row = document.createElement('li');
  const left = document.createElement('div');
  const timeText = el('time').textContent || new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const labelSpan = document.createElement('span');
  labelSpan.textContent = `${timeText}  ${targetId}`;
  const kindTag = document.createElement('span');
  kindTag.className = `hist-tag ${source ? 'live' : 'sim'}`;
  kindTag.textContent = source ? '实测' : '模拟';
  left.append(labelSpan, kindTag);

  const valSpan = document.createElement('span');
  valSpan.className = 'hist-val';
  valSpan.textContent = `${latest.value} ${latest.unit}`;

  row.append(left, valSpan);
  el('history').prepend(row);
  el('historyEmpty')?.classList.add('hidden');

  window.dispatchEvent(new CustomEvent('hf-meter',{detail:{kind:'measurement',source:source?'live':'mock',ref:targetId,
    selectedAt,confirmedAt:Date.now(),data:latest}}))
  historyCount += 1;
  selectedAt = Date.now();
  updateBadges();
  updateSaveButtons();
}

el('live').addEventListener('click', () => {
  if (source) return stopMeter();
  stopMeter('正在连接本机 DM40A 服务…');
  put('live', '断开连接');
  put('tag', '连接中');
  source = new EventSource('http://127.0.0.1:8766/stream');
  timeout = setTimeout(() => stopMeter('连接超时，请检查仪表。'), 22000);
  source.onmessage = (e) => handleSample(JSON.parse(e.data));
  source.onerror = () => stopMeter('未连接。请检查仪表和本机服务 python -m assistant.meter_stream');
});

el('demo').addEventListener('click', () => {
  if (timer) return stopMeter();
  stopMeter('模拟 3.3 V 信号，仅用于演示，与实际测点无关。');
  put('demo', '停止模拟');
  let i = 0;
  function tick() {
    handleSample({
      ok: true,
      value: +(3.3 + 0.004 * Math.sin(i++ * 0.43) + 0.002 * Math.cos(i * 1.6)).toFixed(3),
      unit: 'V',
      mode: '直流电压',
      timestamp: Date.now() / 1000,
    });
  }
  tick();
  timer = setInterval(tick, 420);
});

el('save').addEventListener('click', saveConfirmedRecord);

window.addEventListener('pagehide', () => {
  stopMeter();
  stopCam();
});

// Expose read-only console diagnostics hook for automated verification
window.__hackflowsConsole = {
  getState: () => ({
    ...sync.getState(),
    activeDrawerTab,
    historyCount,
    demoRunning: Boolean(timer),
    liveConnected: Boolean(source),
    latestSample: latest,
  }),
  setDrawerTab,
  setViewTab,
};
