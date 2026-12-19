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

// Aligned verbatim with assistant/DM40A_使用与二次开发手册.md and dm40a_refs/dm40ble/dm40ble.py
const METER_MODES = {
  dc_voltage: { code: '0x30', verified: true, label: '直流电压', rawMode: 'DC Voltage', unit: 'mV', cat: 'voltage', hint: '实测已确认 · 测供电/逻辑电平（黑笔接 GND，驱动返回 mV）。' },
  ac_voltage: { code: '0x70', verified: true, label: '交流电压', rawMode: 'AC Voltage', unit: 'mV', cat: 'voltage', hint: '实测已确认 · 测交流输入或纹波（驱动返回 mV）。' },
  dc_current: { code: '0x39', verified: true, label: '直流电流', rawMode: 'DC Current', unit: 'mA', cat: 'current', hint: '实测已确认 · 需串联进回路并确认表笔插孔（驱动返回 mA）。' },
  ac_current: { code: '0x79', verified: true, label: '交流电流', rawMode: 'AC Current', unit: 'mA', cat: 'current', hint: '实测已确认 · 需串联进交流回路并确认表笔插孔（驱动返回 mA）。' },
  resistance: { code: '0x32', verified: false, label: '电阻', rawMode: 'Resistance', unit: 'Ω', cat: 'resistance', hint: '驱动推测码（待真机核对）· 请断电测阻值（驱动返回 Ω）。' },
  continuity: { code: '0x44', verified: true, label: '通断', rawMode: 'Continuity', unit: 'Ω', cat: 'resistance', hint: '实测已确认 · 断电测跳线或短路（驱动返回 Ω）。' },
  diode: { code: '0x04', verified: true, label: '二极管', rawMode: 'Diode', unit: 'V', cat: 'diode', hint: '实测已确认 · 断电测正向压降（驱动返回 V）。' },
  capacitance: { code: '0x03', verified: true, label: '电容', rawMode: 'Capacitance', unit: 'nF', cat: 'signal', hint: '实测已确认 · 断电放电后测容值（驱动返回 nF）。' },
  frequency: { code: '0x05', verified: true, label: '频率', rawMode: 'Frequency', unit: 'Hz', cat: 'signal', hint: '实测已确认 · 测晶振或 PWM 频率（驱动返回 Hz）。' },
  temperature: { code: '0x45', verified: true, label: '温度', rawMode: 'Temperature', unit: '°C', cat: 'temp', hint: '实测已确认 · 需热电偶探头（驱动返回 °C）。' },
};

function resolveModeKey(modeText = '') {
  const t = String(modeText).toLowerCase();
  if (!t) return '';
  if (t.includes('通断') || t.includes('cont') || t.includes('beep')) return 'continuity';
  if (t.includes('二极') || t.includes('diode')) return 'diode';
  if (t.includes('电容') || t.includes('cap')) return 'capacitance';
  if (t.includes('频率') || t.includes('freq')) return 'frequency';
  if (t.includes('温度') || t.includes('temp')) return 'temperature';
  if (t.includes('电阻') || t.includes('res') || t.includes('ohm')) return 'resistance';
  if (t.includes('交流电') || t.includes('ac current') || t.includes('aca')) return 'ac_current';
  if (t.includes('直流电') || t.includes('dc current') || t.includes('dca')) return 'dc_current';
  if (t.includes('交流') || t.includes('ac volt') || t.includes('acv')) return 'ac_voltage';
  if (t.includes('直流') || t.includes('dc volt') || t.includes('dcv') || t.includes('volt')) return 'dc_voltage';
  return '';
}

function setActiveModeVisual(modeKey) {
  const card = document.querySelector('.meter-card');
  const info = METER_MODES[modeKey];
  if (card) {
    if (info) card.dataset.modeCat = info.cat;
    else delete card.dataset.modeCat;
  }
  document.querySelectorAll('#modeGrid .mode-pill').forEach((btn) => {
    const active = btn.dataset.modeKey === modeKey;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  const hint = el('modeHint');
  if (hint) {
    hint.textContent = info ? `${info.label}（${info.unit}）` : '';
  }
}
let historyCount = 0;
let activeDrawerTab = 'component';
let viewerBoundWindow = null;
let meterRecords = [];

function getStorageKey() {
  const st = sync.getState();
  const proj = st.projectId || st.projectName || 'hackflows';
  return `hackflows.meterRecords.v1:${proj}`;
}

function loadMeterRecords() {
  try {
    const raw = localStorage.getItem(getStorageKey());
    const parsed = raw ? JSON.parse(raw) : [];
    meterRecords = Array.isArray(parsed) ? parsed.slice(0, 200) : [];
  } catch {
    meterRecords = [];
  }
  historyCount = meterRecords.length;
  renderHistory();
  updateBadges();
}

function persistMeterRecords() {
  try {
    localStorage.setItem(getStorageKey(), JSON.stringify(meterRecords.slice(0, 200)));
  } catch {}
}

function getViewerBridge() {
  try {
    return viewer.contentWindow?.__hackflowsViewer || null;
  } catch {
    return null;
  }
}

function getActiveMeasureTarget() {
  const st = sync.getState();
  const pair = getViewerBridge()?.getProbePair?.() || null;
  if (pair?.red && pair?.black) {
    return {
      target: pair.red,
      redTip: pair.red,
      blackTip: pair.black,
      label: `红 ${pair.red} / 黑 ${pair.black}`,
    };
  }
  if (st.meterTarget) {
    return { target: st.meterTarget, redTip: st.meterTarget, blackTip: '', label: st.meterTarget };
  }
  if (st.designator) {
    return { target: st.designator, redTip: st.designator, blackTip: '', label: st.designator };
  }
  return { target: '', redTip: '', blackTip: '', label: '未选测点 / 表笔' };
}

function updateMeterTargetLine() {
  const line = el('meterTargetLine');
  if (!line) return;
  const info = getActiveMeasureTarget();
  line.textContent = `记录归属：${info.label}`;
}

function hasFreshReading() {
  return Boolean(latest && Number.isFinite(latest.timestamp) && Date.now() - latest.timestamp * 1000 <= 5000);
}

function canSaveCurrentReading() {
  const targetId = sync.getState().meterTarget;
  return Boolean(targetId && hasFreshReading() && latest.timestamp * 1000 > selectedAt);
}

function canSaveAnyReading() {
  return hasFreshReading();
}

function updateSaveButtons() {
  updateMeterTargetLine();
  const canSave = canSaveCurrentReading();
  const saveBtn = el('save');
  if (saveBtn) {
    saveBtn.disabled = !canSave;
    saveBtn.textContent = source ? '确认表笔位置并记录实测' : '确认记录当前模拟读数';
  }
  const meterSaveBtn = el('meterSave');
  if (meterSaveBtn) {
    meterSaveBtn.disabled = !canSaveAnyReading();
    meterSaveBtn.textContent = source ? '记录实测' : '记录读数';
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
  updateMeterTargetLine();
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
  const uartProfile = el('camIoUartProfile')?.value;
  const uart = camIoCapabilities?.uart?.profiles?.[uartProfile];
  const spiProfile = el('camIoSpiProfile')?.value;
  const spi = camIoCapabilities?.spi?.profiles?.[spiProfile];
  const pwmProfile = el('camIoPwmProfile')?.value;
  const pwm = camIoCapabilities?.pwm?.profiles?.[pwmProfile];
  const canWrite = camIoOnline && Boolean(gpio?.write_allowed) && !camIoBusy;
  el('camIoRefresh').disabled = camIoBusy;
  el('camIoSet0').disabled = !canWrite;
  el('camIoSet1').disabled = !canWrite;
  el('camIoUartRead').disabled = camIoBusy || !camIoOnline || !uart?.control_enabled;
  el('camIoUartWrite').disabled = camIoBusy || !camIoOnline || !uart?.control_enabled || !uart?.tx_allowed;
  el('camIoSpiTransfer').disabled = camIoBusy || !camIoOnline || !spi?.control_enabled;
  el('camIoPwmSet').disabled = camIoBusy || !camIoOnline || !pwm?.control_enabled;
}

function setCamIoProfileOptions(id, profiles) {
  const select = el(id);
  if (!select) return;
  const current = select.value;
  select.replaceChildren(new Option('选择已启用 profile', ''));
  for (const [name, profile] of Object.entries(profiles || {})) {
    const option = new Option(`${name} · ${profile.device || profile.pin || 'profile'}`, name);
    option.disabled = !profile.control_enabled;
    select.add(option);
  }
  if ([...select.options].some((option) => option.value === current && !option.disabled)) select.value = current;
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
  setCamIoProfileOptions('camIoUartProfile', {});
  setCamIoProfileOptions('camIoSpiProfile', {});
  setCamIoProfileOptions('camIoPwmProfile', {});
  put('camIoPwmNotice', 'PWM API 和 pin/channel 映射尚未在当前 MaixPy 固件验证，控制禁用。');
  put('camIoUartLog', '未读取串口数据。');
  put('camIoSpiLog', '未进行 SPI 传输。');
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
    setCamIoProfileOptions('camIoUartProfile', uart.profiles);
    setCamIoProfileOptions('camIoSpiProfile', spi.profiles);
    setCamIoProfileOptions('camIoPwmProfile', capabilities.pwm?.profiles);
    put('camIoPwmNotice', capabilities.pwm?.control_enabled
      ? '仅允许 profile 中声明的 PWM pin/channel，设置后必须核对设备回执。'
      : (capabilities.pwm?.reason || 'PWM 控制未启用。'));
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

async function setCamIoPwm() {
  const profile = el('camIoPwmProfile').value;
  const frequency = Number(el('camIoPwmFreq').value);
  const duty = Number(el('camIoPwmDuty').value);
  if (!profile || !Number.isInteger(frequency) || frequency < 1 || !Number.isInteger(duty) || duty < 0 || duty > 100) return;
  camIoBusy = true;
  setCamIoButtons();
  try {
    await fetchCamIo(`/api/cam-io/pwm/${encodeURIComponent(profile)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ frequency_hz: frequency, duty_percent: duty }),
    });
  } catch (error) {
    put('camIoPwmNotice', error.message || 'PWM 操作失败。');
  } finally {
    camIoBusy = false;
    setCamIoButtons();
  }
}

async function readCamIoUart() {
  const profile = el('camIoUartProfile').value;
  if (!profile) return;
  camIoBusy = true;
  setCamIoButtons();
  try {
    const reply = await fetchCamIo(`/api/cam-io/uart/${encodeURIComponent(profile)}/read?max_bytes=4096&timeout_ms=100`);
    const data = reply.data || {};
    put('camIoUartLog', `${formatCamIoTime(reply.ts_ms)} · ${data.port || profile} · ${data.bytes_read || 0} bytes\nhex: ${data.hex || ''}\nbase64: ${data.base64 || ''}\nsource: ${reply.source || 'unknown'} · seq: ${reply.seq ?? '—'} · request_id: ${reply.request_id || '—'}`);
  } catch (error) {
    put('camIoUartLog', error.message || 'UART 读取失败。');
  } finally {
    camIoBusy = false;
    setCamIoButtons();
  }
}

async function writeCamIoUart() {
  const profile = el('camIoUartProfile').value;
  const hex = el('camIoUartHex').value.trim();
  if (!profile || !hex) return;
  camIoBusy = true;
  setCamIoButtons();
  try {
    const reply = await fetchCamIo(`/api/cam-io/uart/${encodeURIComponent(profile)}/write`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hex }),
    });
    put('camIoUartLog', `已发送 ${reply.data?.bytes_written ?? 0} bytes\nhex: ${reply.data?.hex || ''}\nsource: ${reply.source || 'unknown'} · seq: ${reply.seq ?? '—'} · request_id: ${reply.request_id || '—'}`);
  } catch (error) {
    put('camIoUartLog', error.message || 'UART 发送失败。');
  } finally {
    camIoBusy = false;
    setCamIoButtons();
  }
}

async function transferCamIoSpi() {
  const profile = el('camIoSpiProfile').value;
  const hex = el('camIoSpiHex').value.trim();
  const mode = Number(el('camIoSpiMode').value);
  const speed = Number(el('camIoSpiSpeed').value);
  if (!profile || !hex || !Number.isInteger(mode) || mode < 0 || mode > 3 || !Number.isInteger(speed) || speed < 1) return;
  camIoBusy = true;
  setCamIoButtons();
  try {
    const reply = await fetchCamIo(`/api/cam-io/spi/${encodeURIComponent(profile)}/transfer`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hex, mode, speed_hz: speed }),
    });
    const data = reply.data || {};
    put('camIoSpiLog', `tx: ${data.tx_hex || hex}\nrx: ${data.rx_hex || ''}\nmode: ${data.mode ?? mode} · speed: ${data.speed_hz ?? speed}\nsource: ${reply.source || 'unknown'} · seq: ${reply.seq ?? '—'} · request_id: ${reply.request_id || '—'}`);
  } catch (error) {
    put('camIoSpiLog', error.message || 'SPI 传输失败。');
  } finally {
    camIoBusy = false;
    setCamIoButtons();
  }
}

el('camIoUartProfile').addEventListener('change', setCamIoButtons);
el('camIoSpiProfile').addEventListener('change', setCamIoButtons);
el('camIoPwmProfile').addEventListener('change', setCamIoButtons);
el('camIoUartRead').addEventListener('click', readCamIoUart);
el('camIoUartWrite').addEventListener('click', writeCamIoUart);
el('camIoSpiTransfer').addEventListener('click', transferCamIoSpi);
el('camIoPwmSet').addEventListener('click', setCamIoPwm);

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
  if (!camLocalPlayer || event.source !== camFrame.contentWindow || event.data.generation !== String(camGeneration)) return;
  if (!event.data.failed) put('camError', '');
  put('camBadge', event.data.retrying ? '等待重连' : event.data.live ? '实时画面' : event.data.failed ? '连接失败' : '连接中');
  put('camStatus', event.data.message || '等待设备视频帧…');
  if (event.data.failed) put('camError', event.data.message || 'WebRTC 视频连接失败。');
});

try {
  camUrl.value = localStorage.getItem('hackflows.cam.url') || 'http://10.174.103.1:8000/';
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
    url = new URL(/^(?:\d{1,3}\.){3}\d{1,3}$/.test(raw) ? `http://${raw}:8000/` : raw);
    if (url.hostname === '0.0.0.0') throw new Error('0.0.0.0 是监听地址，请填写设备 USB 或 Wi-Fi IP。');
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
    playerUrl.searchParams.set('generation', String(generation));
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
  setActiveModeVisual('');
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
  put('message', reason || '已停止采样。');
  renderConsoleInspector();
}

function handleSample(d) {
  if (d && d.event === 'command') return;
  if (d && d.status === 'scanning') {
    clearTimeout(timeout);
    resetMeterDisplay();
    put('tag', '扫描中');
    el('tag')?.classList.remove('live');
    put('live', '断开连接');
    put('message', d.message || '正在自动扫描 DM40A…');
    return;
  }
  if (source) {
    window.dispatchEvent(new CustomEvent('hf-meter',{detail:{kind:'sample',source:'live',data:d}}))
  }
  if (!d.ok || !Number.isFinite(d.value) || !Number.isFinite(d.timestamp)) {
    put('message', d.error || '等待有效读数…');
    return;
  }
  if (source && Math.abs(Date.now() - d.timestamp * 1000) > 8000) {
    put('message', '等待新读数…');
    return;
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
  const resolvedMode = resolveModeKey(d.mode);
  const modeInfo = resolvedMode ? METER_MODES[resolvedMode] : null;
  const siHint = Number.isFinite(d.si_value) && d.unit === 'mV'
    ? ` · ≈ ${d.si_value.toFixed(3)} V`
    : '';
  put('mode', (modeInfo ? modeInfo.label : d.mode) + siHint);
  if (resolvedMode) setActiveModeVisual(resolvedMode);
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
    const devLabel = d.address ? `${d.device || 'DM40A'} (${d.address})` : 'DM40A';
    put('message', `${devLabel} 只读采样中，确认表笔位置后手动记录。`);
    clearTimeout(timeout);
    put('live', '立即重连');
    timeout = setTimeout(() => {
      put('tag', '等待读数');
      el('tag')?.classList.remove('live');
      put('message', '读数稍慢，保持连接等待中…');
    }, 8000);
  }
}

function renderHistory() {
  const list = el('history');
  if (!list) return;
  list.innerHTML = '';
  const has = meterRecords.length > 0;
  el('historyEmpty')?.classList.toggle('hidden', has);
  if (el('historyExport')) el('historyExport').disabled = !has;
  if (el('historyClear')) el('historyClear').disabled = !has;

  for (const rec of meterRecords) {
    const row = document.createElement('li');
    row.title = '点击在 3D 视图定位该记录';

    const top = document.createElement('div');
    top.className = 'hist-top';

    const left = document.createElement('div');
    left.className = 'hist-left';
    const labelSpan = document.createElement('span');
    labelSpan.textContent = `${rec.timeText}  ${rec.target || '未指定测点'}`;
    const kindTag = document.createElement('span');
    kindTag.className = `hist-tag ${rec.source === 'live' ? 'live' : 'sim'}`;
    kindTag.textContent = rec.source === 'live' ? '实测' : '模拟';
    left.append(labelSpan, kindTag);

    const right = document.createElement('div');
    right.className = 'hist-right';
    const valSpan = document.createElement('span');
    valSpan.className = 'hist-val';
    valSpan.textContent = `${rec.value} ${rec.unit}`;
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'hist-del';
    delBtn.textContent = '×';
    delBtn.title = '删除这条记录';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      meterRecords = meterRecords.filter((x) => x.id !== rec.id);
      historyCount = meterRecords.length;
      persistMeterRecords();
      renderHistory();
      updateBadges();
    });
    right.append(valSpan, delBtn);

    top.append(left, right);
    row.append(top);

    const metaParts = [];
    if (rec.mode) metaParts.push(rec.mode);
    if (rec.redTip && rec.blackTip) metaParts.push(`红 ${rec.redTip} / 黑 ${rec.blackTip}`);
    if (rec.note) metaParts.push(`备注：${rec.note}`);
    if (metaParts.length) {
      const meta = document.createElement('div');
      meta.className = 'hist-meta';
      meta.textContent = metaParts.join(' · ');
      row.append(meta);
    }

    if (rec.thumbUrl) {
      const link = document.createElement('a');
      link.href = rec.thumbUrl;
      link.target = '_blank';
      link.rel = 'noopener';
      link.addEventListener('click', (e) => e.stopPropagation());
      const img = document.createElement('img');
      img.src = rec.thumbUrl;
      img.alt = '实测抓拍';
      img.style.cssText = 'max-width:120px;max-height:72px;border-radius:4px;border:1px solid #334d64;margin-top:4px;display:block';
      link.append(img);
      row.append(link);
    }

    row.addEventListener('click', () => {
      const bridge = getViewerBridge();
      if (!bridge) return;
      setViewTab('3d');
      if (rec.redTip && rec.blackTip && bridge.setProbePoints) {
        const redSel = el('redTip');
        const blackSel = el('blackTip');
        if (redSel && blackSel) {
          redSel.value = rec.redTip;
          blackSel.value = rec.blackTip;
          redSel.onchange?.();
        } else {
          bridge.setProbePoints(rec.redTip, rec.blackTip);
        }
        bridge.presentProbes?.();
      } else if (rec.target && rec.target !== '未指定测点') {
        const comp = String(rec.target).split('.')[0];
        const pad = String(rec.target).includes('.') ? String(rec.target).split('.')[1] : null;
        bridge.selectComponent?.(comp, { focus: true, selectedPad: pad, source: 'history' });
      }
    });

    list.append(row);
  }
}

function saveConfirmedRecord({ allowAnyTarget = false, note: noteOverride = null } = {}) {
  if (!hasFreshReading()) return null;
  if (!allowAnyTarget && !canSaveCurrentReading()) return null;

  const info = getActiveMeasureTarget();
  const targetId = info.target || '未指定测点';
  const noteInput = el('meterNote');
  const note = typeof noteOverride === 'string' ? noteOverride.trim() : (noteInput ? noteInput.value.trim() : '');
  const timeText = el('time').textContent || new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const isLive = Boolean(source);

  const snap = window.__hackflowsCamera?.snapshot?.({ maxWidth: 960, quality: 0.82 }) || null;
  const thumb = snap ? (window.__hackflowsCamera?.snapshot?.({ maxWidth: 280, quality: 0.6 })?.dataUrl || '') : '';
  const rec = {
    id: crypto.randomUUID(),
    timestamp: latest.timestamp * 1000,
    timeText,
    target: targetId,
    redTip: info.redTip,
    blackTip: info.blackTip,
    value: latest.value,
    unit: latest.unit,
    mode: latest.mode || '',
    source: isLive ? 'live' : 'mock',
    note,
    ...(thumb ? { thumbUrl: thumb } : {}),
  };

  meterRecords.unshift(rec);
  if (meterRecords.length > 200) meterRecords.length = 200;
  historyCount = meterRecords.length;
  persistMeterRecords();
  renderHistory();
  if (noteInput) noteInput.value = '';

  window.dispatchEvent(new CustomEvent('hf-meter', {
    detail: {
      kind: 'measurement',
      source: rec.source,
      ref: targetId,
      selectedAt,
      confirmedAt: Date.now(),
      data: {
        ...latest,
        redTip: rec.redTip,
        blackTip: rec.blackTip,
        note: rec.note,
        ...(snap?.dataUrl ? { snapshot: snap.dataUrl } : {}),
      },
    },
  }));

  window.__hackflowsHud?.show({
    badge: isLive ? '已记录实测' : '已记录模拟',
    step: info.label,
    title: `${rec.value} ${rec.unit} · ${targetId}`,
    detail: [rec.mode, note ? `备注：${note}` : ''].filter(Boolean).join(' · '),
    tone: 'done',
    autoHideMs: 2600,
  });

  selectedAt = Date.now();
  updateBadges();
  updateSaveButtons();
  return rec;
}

function exportHistoryCsv() {
  if (!meterRecords.length) return;
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = ['时间', '目标', '来源', '档位', '数值', '单位', '红笔', '黑笔', '备注'];
  const rows = meterRecords.map((r) => [
    r.timeText,
    r.target,
    r.source === 'live' ? '实测' : '模拟',
    r.mode,
    r.value,
    r.unit,
    r.redTip,
    r.blackTip,
    r.note,
  ]);
  const csv = '\uFEFF' + [header, ...rows].map((line) => line.map(esc).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `hackflows-meter-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

let meterAutoEnabled = true;
let meterRetryTimer = null;

function scheduleMeterRetry(reason) {
  stopMeter(reason);
  if (!meterAutoEnabled) return;
  clearTimeout(meterRetryTimer);
  put('tag', '重连中');
  put('live', '断开连接');
  meterRetryTimer = setTimeout(() => {
    meterRetryTimer = null;
    if (meterAutoEnabled && !source) connectMeter({ auto: true });
  }, 1000);
}

function connectMeter({ auto = false } = {}) {
  clearTimeout(meterRetryTimer);
  meterRetryTimer = null;
  if (source) return;
  stopMeter(auto ? '正在自动扫描 DM40A…' : '正在连接本机 DM40A 服务…');
  put('live', '立即重连');
  put('tag', '扫描中');
  source = new EventSource('http://127.0.0.1:8766/stream');
  timeout = null;
  source.onmessage = (e) => handleSample(JSON.parse(e.data));
  source.onerror = () => scheduleMeterRetry('连接中断，1 秒后自动重连…');
}

el('live').addEventListener('click', () => {
  meterAutoEnabled = true;
  clearTimeout(meterRetryTimer);
  meterRetryTimer = null;
  stopMeter('正在重新连接 DM40A…');
  connectMeter({ auto: false });
});

let meterCmdBusy = false;
let meterHoldOn = false;
let meterRelOn = false;

function syncMeterCtrlButtons() {
  const holdBtn = el('btnHold');
  const relBtn = el('btnRel');
  if (holdBtn) {
    holdBtn.classList.toggle('btn-accent', meterHoldOn);
    holdBtn.textContent = meterHoldOn ? 'HOLD · 开' : 'HOLD';
  }
  if (relBtn) {
    relBtn.classList.toggle('btn-accent', meterRelOn);
    relBtn.textContent = meterRelOn ? 'REL · 开' : 'REL';
  }
}

async function sendMeterCommand(payload, label) {
  const hint = el('modeHint');
  if (!source) {
    if (hint) hint.textContent = `未连接仪表，无法下发「${label}」`;
    return { ok: false };
  }
  if (meterCmdBusy) return { ok: false };
  meterCmdBusy = true;
  if (hint) hint.textContent = `正在向 DM40A 发送「${label}」…`;
  try {
    const res = await fetch('http://127.0.0.1:8766/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || !data.ok) {
      if (hint) hint.textContent = `「${label}」失败：${data.error || `HTTP ${res.status}`}`;
      return data;
    }
    if (hint) hint.textContent = data.summary || `已发送「${label}」`;
    window.dispatchEvent(new CustomEvent('hf-meter', { detail: { kind: 'command', source: 'live', data } }));
    return data;
  } catch (err) {
    if (hint) hint.textContent = `指令发送失败：${err.message || err}`;
    return { ok: false, error: String(err) };
  } finally {
    meterCmdBusy = false;
  }
}

document.querySelectorAll('#modeGrid .mode-pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    const modeKey = btn.dataset.modeKey;
    const m = METER_MODES[modeKey];
    const hint = el('modeHint');
    if (!m) return;
    if (!source) {
      if (hint) hint.textContent = `${m.label}（${m.unit}）· 连接仪表后可下发切换指令`;
      return;
    }
    sendMeterCommand({ action: 'set_mode', mode: modeKey }, m.label);
  });
});

el('btnHold')?.addEventListener('click', async () => {
  const next = !meterHoldOn;
  const res = await sendMeterCommand({ action: 'hold', enabled: next }, `HOLD ${next ? '开启' : '关闭'}`);
  if (res.ok) {
    meterHoldOn = next;
    syncMeterCtrlButtons();
  }
});

el('btnRel')?.addEventListener('click', async () => {
  const next = !meterRelOn;
  const res = await sendMeterCommand({ action: 'rel', enabled: next }, `REL ${next ? '开启' : '关闭'}`);
  if (res.ok) {
    meterRelOn = next;
    syncMeterCtrlButtons();
  }
});

el('btnReset')?.addEventListener('click', async () => {
  const res = await sendMeterCommand({ action: 'reset' }, '复位 REL/HOLD');
  if (res.ok) {
    meterHoldOn = false;
    meterRelOn = false;
    syncMeterCtrlButtons();
  }
});

el('save').addEventListener('click', () => saveConfirmedRecord({ allowAnyTarget: false }));
el('meterSave')?.addEventListener('click', () => saveConfirmedRecord({ allowAnyTarget: true }));
el('meterNote')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && canSaveAnyReading()) saveConfirmedRecord({ allowAnyTarget: true });
});
el('historyExport')?.addEventListener('click', exportHistoryCsv);
el('historyClear')?.addEventListener('click', () => {
  if (!meterRecords.length || !window.confirm('确定清空当前工程的本地测量记录吗？')) return;
  meterRecords = [];
  historyCount = 0;
  persistMeterRecords();
  renderHistory();
  updateBadges();
});
loadMeterRecords();
connectMeter({ auto: true });
window.addEventListener('hf-board', () => loadMeterRecords());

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
  saveMeasurement: (opts = {}) => saveConfirmedRecord({ allowAnyTarget: true, ...opts }),
};
