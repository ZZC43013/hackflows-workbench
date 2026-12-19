import { createMockHost } from '/mock-host.mjs';
import { mountModel } from '/workbench-3d/index.js';

const $ = (id) => document.getElementById(id);

const viewerBase = new URLSearchParams(location.search).has('express') ? '/viewer-3d' : '';
const modelSlot = $('model-slot');
const emptyHint = $('emptySlotHint');
const tpSelect = $('hostTpSelect');
const eventLog = $('eventLog');

// Load real hackflows bundle manifest & board.json for testpoint display
const [bundleRes, boardRes] = await Promise.all([
  fetch('/api/exports/hackflows/bundle').then((r) => r.json()),
  fetch('/board.json').then((r) => r.json()),
]);
const hackflowsManifest = bundleRes.manifest;
const boardParts = boardRes.parts || {};
const knownRefs = Object.keys(boardParts);

const tpList = Object.entries(boardParts)
  .filter(([id]) => /^TP\d+$/.test(id))
  .sort((a, b) => Number(a[0].slice(2)) - Number(b[0].slice(2)));
for (const [id, p] of tpList) {
  tpSelect.add(new Option(`${id} · ${p.net}（设计预期 ${p.expected}）`, id));
}

let sessionIndex = 1;
let host = createMockHost();
let hostUnsub = null;
let mounted3d = null;
let hostReqSeq = 0;
let eventCount = 0;
let edaSimOnline = true;
let edaSimMismatch = false;

function addLog(tag, cls, text) {
  eventCount += 1;
  const line = document.createElement('div');
  line.className = 'log-entry';
  const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const span = document.createElement('span');
  span.className = cls;
  span.textContent = `[${time} ${tag}] `;
  line.append(span, document.createTextNode(text));
  eventLog.prepend(line);
  const st = mounted3d?.getState?.();
  $('eventStats').textContent = `事件 ${eventCount} · 宿主去重 ${st?.sync?.dedupedHostEvents || 0}`;
}

function updateEmptySlotHint() {
  emptyHint.classList.toggle('hidden', modelSlot.childNodes.length > 0);
}

async function refreshHostUi() {
  const ctx = await host.getContext();
  $('sessionPill').textContent = `会话: ${ctx.session_id}`;
  $('hostRef').textContent = ctx.ref || '—';
  $('hostStep').textContent = ctx.step_id || '—';
  tpSelect.value = ctx.ref || '';
  $('btnHostConfirm').disabled = !ctx.ref || !ctx.step_id;

  if (ctx.latest) {
    $('hostReading').textContent = `${ctx.latest.value} ${ctx.latest.unit}`;
  } else {
    $('hostReading').textContent = '—';
  }

  const p = ctx.ref ? boardParts[ctx.ref] : null;
  if (p) {
    $('tpExpectBox').textContent =
      `${ctx.ref} · 网络 ${p.net} · 坐标 (${p.x_mm}, ${p.y_mm}) mm\n` +
      `设计预期：${p.condition} → ${p.expected}（静态预期，非实测，不可据此判定 F2 故障）`;
  } else {
    $('tpExpectBox').textContent = '未选择测点。选择 TP4 可通过 host.invoke("viewer.focus") 触发 focus.changed 联动 3D。';
  }
}

function bindHost() {
  hostUnsub?.();
  hostUnsub = host.subscribe((ev) => {
    addLog('HOST', 'tag-host', `#${ev.seq} ${ev.type} ${JSON.stringify(ev.data)}`);
    refreshHostUi();
  });
  host.invoke('cam.status', {}, `cam-${++hostReqSeq}`).then((res) => {
    if (res?.ok) {
      $('camHeartbeat').textContent = res.data.heartbeat || 'unknown';
      $('camI2c').textContent = res.data.i2c === null ? '未知 (null)' : String(res.data.i2c);
    }
  });
  refreshHostUi();
}

function syncUiFromMountState(st) {
  if (!st || st.destroyed) {
    $('viewerComp').textContent = '未挂载';
    $('edaSimBadge').textContent = '未挂载';
    $('edaStatusText').textContent = '已卸载（空槽）';
    $('edaOutcomeText').textContent = '—';
    $('btnMount').disabled = false;
    $('btnUnmount').disabled = true;
    for (const id of ['btnSimEdaU1', 'btnSimEdaOffline', 'btnSimMismatch', 'btnSimLocate', 'edaOutcomeMode']) {
      $(id).disabled = true;
    }
    updateEmptySlotHint();
    return;
  }

  $('viewerComp').textContent = st.sync.selectedDesignator
    ? `${st.sync.selectedDesignator}${st.sync.activeNet ? ` (${st.sync.activeNet})` : ''}${st.sync.selectedIsTestPoint ? ' · 测点' : ' · 普通器件'}`
    : '无选中';

  const eda = st.eda;
  $('edaSimBadge').textContent = eda.online ? '模拟在线' : '模拟离线';
  $('edaStatusText').textContent = eda.statusLabel;
  $('edaOutcomeText').textContent = eda.outcome
    ? `${eda.outcome.state} · ${eda.outcome.ref || ''}${eda.outcome.zoomed ? ' (zoomed)' : ''}${eda.outcome.error ? ` (${eda.outcome.error})` : ''}`
    : '—';

  $('btnMount').disabled = false;
  $('btnUnmount').disabled = false;
  $('btnSimEdaU1').disabled = !eda.online;
  $('btnSimEdaOffline').disabled = false;
  $('btnSimEdaOffline').textContent = eda.online ? '切换 EDA 离线' : '恢复 EDA 在线';
  $('btnSimMismatch').disabled = false;
  $('btnSimMismatch').classList.toggle('active', edaSimMismatch);
  $('btnSimLocate').disabled = !eda.canLocate || !st.sync.selectedDesignator;
  $('edaOutcomeMode').disabled = false;

  $('eventStats').textContent = `事件 ${eventCount} · 宿主去重 ${st.sync.dedupedHostEvents || 0}`;
  updateEmptySlotHint();
}

async function doMount(customManifest = hackflowsManifest) {
  edaSimOnline = true;
  edaSimMismatch = false;
  $('edaOutcomeMode').value = 'selected';

  mounted3d = mountModel({
    container: modelSlot,
    host,
    manifest: customManifest,
    viewerUrl: viewerBase + '/?embed=1',
    inspectorModuleUrl: viewerBase + '/inspector-ui.js',
    inspectorCssUrl: viewerBase + '/inspector-ui.css',
    showInspector: true,
    hostSupportsClear: false,
    eda: {
      mode: 'mock',
      mockOptions: {
        knownRefs,
        autoResolveMs: 420,
        defaultOutcomeMode: 'selected',
      },
    },
    onStateChange: syncUiFromMountState,
  });

  updateEmptySlotHint();
  addLog('3D', 'tag-eda', `显式挂载 mountModel() (${mounted3d.mountId})，等待真实导出模型与快照核验…`);
  const res = await mounted3d.ready;
  addLog('3D', res.snapshotVerified ? 'tag-host' : 'tag-warn', `模型就绪：snapshotVerified=${res.snapshotVerified} (${res.verification?.reason || 'ok'})`);
  syncUiFromMountState(mounted3d.getState());
  return mounted3d;
}

function doUnmount() {
  if (!mounted3d) return;
  const id = mounted3d.mountId;
  mounted3d.destroy();
  mounted3d = null;
  syncUiFromMountState(null);
  addLog('3D', 'tag-warn', `已卸载 ${id}，#model-slot 已恢复为空槽 (childNodes=${modelSlot.childNodes.length})`);
}

// ---- Wire Controls ----
$('btnMount').addEventListener('click', () => doMount());
$('btnUnmount').addEventListener('click', () => doUnmount());

$('btnNewSession').addEventListener('click', () => {
  sessionIndex += 1;
  // Create a fresh mock host with a new session_id (simulating W02 end/start session)
  const baseHost = createMockHost();
  const nextSessionId = `mock-${sessionIndex}`;
  const wrappedHost = {
    async getContext() {
      const c = await baseHost.getContext();
      return { ...c, session_id: nextSessionId };
    },
    subscribe(fn) {
      return baseHost.subscribe((ev) => fn({ ...ev, session_id: nextSessionId }));
    },
    invoke: (name, args, reqId) => baseHost.invoke(name, args, reqId),
    finish: (taskId, summary) => baseHost.finish(taskId, summary),
  };
  host = wrappedHost;
  bindHost();
  if (mounted3d) {
    doMount();
  }
  addLog('SESSION', 'tag-warn', `已切换新会话 ${nextSessionId}，旧步骤与测量已清空`);
});

$('btnToggleLog').addEventListener('click', (e) => {
  const collapsed = $('wbBottom').classList.toggle('collapsed');
  e.target.textContent = collapsed ? '展开底栏' : '收起底栏';
  requestAnimationFrame(() => mounted3d?.getViewerApi?.()?.resize?.());
});

tpSelect.addEventListener('change', async () => {
  const ref = tpSelect.value;
  if (!ref) return;
  const res = await host.invoke('viewer.focus', { ref }, `ui-focus-${++hostReqSeq}`);
  if (!res.ok) addLog('HOST', 'tag-warn', `viewer.focus(${ref}) 失败: ${res.error}`);
});

$('btnHostConfirm').addEventListener('click', async () => {
  const ctx = await host.getContext();
  if (!ctx.ref || !ctx.step_id) return;
  const res = await host.invoke('meter.confirm', { ref: ctx.ref, step_id: ctx.step_id }, `ui-confirm-${++hostReqSeq}`);
  if (!res.ok) {
    addLog('HOST', 'tag-warn', `meter.confirm 失败: ${res.error}`);
  }
});

$('btnSimVoice').addEventListener('click', async () => {
  const ref = $('simVoiceInput').value.trim().toUpperCase();
  if (!ref) return;
  const res = await host.invoke('viewer.focus', { ref }, `voice-focus-${++hostReqSeq}`);
  if (!res.ok) {
    addLog('VOICE', 'tag-warn', `模拟语音聚焦 ${ref} 被宿主拒绝: ${res.error}`);
  } else {
    $('simVoiceInput').value = '';
  }
});

$('btnSimEdaU1').addEventListener('click', () => {
  const mockClient = mounted3d?.getEdaAdapter?.()?.getClient?.();
  if (!mockClient?.simulateEdaSelect) return;
  mockClient.simulateEdaSelect('U1');
  addLog('EDA', 'tag-eda', '模拟嘉立创选中 U1 → 3D 聚焦 U1（不自动回写 EDA / 不修改宿主测点步骤）');
});

$('btnSimEdaOffline').addEventListener('click', () => {
  const mockClient = mounted3d?.getEdaAdapter?.()?.getClient?.();
  if (!mockClient?.setOnline) return;
  edaSimOnline = !edaSimOnline;
  mockClient.setOnline(edaSimOnline);
  addLog('EDA', 'tag-warn', edaSimOnline ? '模拟 EDA 恢复在线' : '模拟 EDA 断线：3D 保持独立操作，反向定位按钮禁用');
});

$('btnSimMismatch').addEventListener('click', () => {
  const mockClient = mounted3d?.getEdaAdapter?.()?.getClient?.();
  if (!mockClient?.setVersionMismatch) return;
  edaSimMismatch = !edaSimMismatch;
  mockClient.setVersionMismatch(edaSimMismatch);
  addLog('EDA', 'tag-warn', edaSimMismatch ? '模拟快照版本不匹配 (409)：已禁用反向定位' : '已恢复快照版本一致');
});

$('edaOutcomeMode').addEventListener('change', (e) => {
  const mockClient = mounted3d?.getEdaAdapter?.()?.getClient?.();
  mockClient?.setNextOutcomeMode?.(e.target.value);
  addLog('EDA', 'tag-eda', `后续反向定位模拟回执切换为: ${e.target.value}`);
});

$('btnSimLocate').addEventListener('click', async () => {
  if (!mounted3d) return;
  const ref = mounted3d.getState().sync.selectedDesignator;
  if (!ref) return;
  addLog('EDA', 'tag-eda', `用户显式点击反向定位到 EDA: ${ref}`);
  const res = await mounted3d.locateInEda(ref);
  addLog('EDA', res.ok ? 'tag-eda' : 'tag-warn', `locate(${ref}) 响应: ${JSON.stringify(res)}`);
});

// Expose demo debug handle for automated browser verification
window.__workbenchDemo = {
  getHost: () => host,
  getMount: () => mounted3d,
  mount: doMount,
  unmount: doUnmount,
  getManifest: () => hackflowsManifest,
};

bindHost();
// Boot mounted by default for immediate demo experience; user can unmount anytime to inspect empty `#model-slot`
await doMount();
