// Cloud Vision panel integrated into the original hardware workbench camera dock.
// Screenshot monitor/Q&A and live video clip analysis both use ModelBest MiniCPM-V.
// Live video is recorded as short MP4/WebM clips in the browser and analysed via
// MiniCPM-V's video_url interface (no Qwen/WebRTC dependency).

import { OverlayController } from './vision-overlay.js';
import { CameraPipeline } from './vision-camera.js';
import { LiveVideoAnalyzer } from './vision-live.js';
import { severityLabel } from './vision-geometry.mjs';

const $ = (id) => document.getElementById(id);
const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const SEVERITY_RANK = { high: 0, medium: 1, low: 2, info: 3 };

const refs = {
  dock: $('cameraDock'),
  body: $('cameraBody'),
  toggleAnalysis: $('cvToggleAnalysis'),
  startLocal: $('cvStartLocal'),
  startDisplay: $('cvStartDisplay'),
  stop: $('cvStop'),
  monitorToggle: $('cvMonitorToggle'),
  realtimeToggle: $('cvRealtimeToggle'),
  videoWrap: $('cvVideoWrap'),
  video: $('cvVideo'),
  overlay: $('cvOverlay'),
  placeholder: $('cvPlaceholder'),
  cameraChip: $('cvCameraChip'),
  monitorChip: $('cvMonitorChip'),
  realtimeChip: $('cvRealtimeChip'),
  toast: $('cvToast'),
  frameInfo: $('cvFrameInfo'),
  analysis: $('cvAnalysis'),
  activeCount: $('cvActiveCount'),
  historyCount: $('cvHistoryCount'),
  activeList: $('cvActiveList'),
  detail: $('cvDetail'),
  question: $('cvQuestion'),
  ask: $('cvAsk'),
  answer: $('cvAnswer'),
  clearPin: $('cvClearPin'),
  clearPinAlerts: $('cvClearPinAlerts'),
  history: $('cvHistory'),
  rtState: $('cvRtState'),
  rtConversation: $('cvRtConversation'),
  rtEvents: $('cvRtEvents'),
  tabs: Array.from(document.querySelectorAll('.cv-tab')),
  panes: Array.from(document.querySelectorAll('.cv-pane')),
};

const state = {
  config: null,
  sessionId: null,
  startingCamera: false,
  monitor: false,
  monitorBusy: false,
  snapshotTimer: null,
  snapshotInFlight: false,
  eventSource: null,
  seenSeq: new Set(),
  activeFindings: [],
  history: [],
  detail: null,
  pinned: null,
  selectedFindingId: null,
  lastSnapshot: null,
  lastFrameSeq: 0,
  liveVideo: null,
  liveState: null,
  liveResults: [],
  liveLogs: [],
  liveErrorAt: 0,
  questionInFlight: false,
  lastSnapshotErrorAt: 0,
  toastTimer: null,
  activeTab: 'alerts',
  lastAnswerEntry: null,
  streamErrorShown: false,
};

const camera = new CameraPipeline({
  video: refs.video,
  onEnded: (label) => {
    void handleCameraEnded(label);
  },
});

const overlay = new OverlayController({
  stage: refs.videoWrap,
  video: refs.video,
  canvas: refs.overlay,
  onSelect: (finding, pinned) => handleOverlaySelect(finding, pinned),
});

// ------------------------------------------------------------------- helpers
function fmtTime(value) {
  const date = typeof value === 'number' ? new Date(value) : value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return '--:--:--';
  return date.toLocaleTimeString('zh-CN', { hour12: false });
}

function fmtMs(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '--';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s`;
}

function showToast(message, kind = '', duration = 4500) {
  refs.toast.textContent = message;
  refs.toast.className = `cv-toast ${kind}`.trim();
  refs.toast.classList.remove('hidden');
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => refs.toast.classList.add('hidden'), duration);
}

async function apiJson(path, method = 'GET', body = undefined) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await fetch(path, init);
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    const error = new Error(data?.error || `请求失败（HTTP ${response.status}）`);
    error.status = response.status;
    error.code = data?.code || '';
    throw error;
  }
  if (data === null) throw new Error('后端返回了无法解析的内容');
  return data;
}

function severityBadge(severity) {
  const level = ['high', 'medium', 'low', 'info'].includes(severity) ? severity : 'info';
  return `<span class="cv-sev ${level}">${esc(severityLabel(level))}</span>`;
}

function kindLabel(kind) {
  if (kind === 'question') return '提问';
  if (kind === 'video') return '实时视频';
  return '监控';
}

function analysisLabel(kind) {
  if (kind === 'question') return 'MiniCPM 视觉分析';
  if (kind === 'video') return '实时视频分析';
  return '持续监控分析';
}

function findingContext(kind) {
  if (kind === 'question') return '提问发现';
  if (kind === 'video') return '实时视频发现';
  return '分析记录发现';
}

function probeListHtml(analysis) {
  const probes = Array.isArray(analysis?.probes) ? analysis.probes : [];
  if (!analysis?.measuring || !probes.length) return '';
  const items = probes
    .map((probe) => {
      const color = probe.color === 'red' ? '红' : probe.color === 'black' ? '黑' : '表笔';
      const colorClass = probe.color === 'red' || probe.color === 'black' ? probe.color : '';
      const net = probe.net ? ` · ${esc(probe.net)}` : '';
      const positions = Array.isArray(probe.positions3d) ? probe.positions3d : [];
      const side = probe.componentSide === 'B' ? '背面' : probe.componentSide === 'T' ? '正面' : '';
      const metaParts = [];
      if (side) metaParts.push(side);
      if (probe.position3d) metaParts.push(`(${probe.position3d.x}, ${probe.position3d.y}, ${probe.position3d.z}) mm`);
      else if (positions.length) metaParts.push(`${positions.length} 个候选焊盘`);
      const meta = metaParts.join(' · ');
      const evidence = probe.evidence ? `<div class="cv-probe-meta">${esc(probe.evidence)}</div>` : '';
      return `<div class="cv-probe-item"><span class="cv-probe-color ${colorClass}"></span><div><div>${color}表笔 · ${esc(probe.component)}.${esc(probe.pin)}${net}</div>${meta ? `<div class="cv-probe-meta">${esc(meta)}</div>` : ''}${evidence}</div></div>`;
    })
    .join('');
  return `<div class="cv-probes"><div class="cv-answer-label">表笔接触引脚</div>${items}</div>`;
}

function probeInlineText(analysis) {
  const probes = Array.isArray(analysis?.probes) ? analysis.probes : [];
  if (!analysis?.measuring || !probes.length) return '';
  return probes
    .map((probe) => {
      const color = probe.color === 'red' ? '红' : probe.color === 'black' ? '黑' : '表笔';
      const side = probe.componentSide === 'B' ? '[背面]' : '';
      return `${color} ${probe.component}.${probe.pin}${side}${probe.net ? `(${probe.net})` : ''}`;
    })
    .join(' / ');
}

// -------------------------------------------------------- 3D sync highlight
// The 3D viewer is a same-origin iframe (auto-preview console).  Probe results
// are mirrored to it; the viewer keeps those highlights separate from manual /
// EDA selection so the two can coexist.
let viewerHighlightRefs = [];
let viewerHighlightTimer = null;
let viewerHighlightGeneration = 0;

function get3dViewerApi() {
  const frame = document.getElementById('viewer');
  if (!frame) return null;
  try {
    return frame.contentWindow?.__hackflowsViewer || null;
  } catch {
    return null;
  }
}

function probeComponentsFromAnalysis(analysis) {
  if (!analysis || !Array.isArray(analysis.probes)) return [];
  const refs = [];
  for (const probe of analysis.probes) {
    const component = String(probe?.component || '').trim().toUpperCase();
    if (component && !refs.includes(component)) refs.push(component);
  }
  return refs;
}

function applyViewerHighlightComponents(refs) {
  viewerHighlightRefs = Array.isArray(refs) ? refs : [];
  const generation = ++viewerHighlightGeneration;
  if (viewerHighlightTimer) {
    clearTimeout(viewerHighlightTimer);
    viewerHighlightTimer = null;
  }
  const attempt = (tries) => {
    if (generation !== viewerHighlightGeneration) return;
    const api = get3dViewerApi();
    if (api?.highlightComponents) {
      try {
        api.highlightComponents(viewerHighlightRefs);
      } catch {
        // The viewer may still be loading its catalog; retry below.
        if (tries < 30) {
          viewerHighlightTimer = setTimeout(() => {
            viewerHighlightTimer = null;
            attempt(tries + 1);
          }, 500);
        }
      }
      return;
    }
    if (tries < 30) {
      viewerHighlightTimer = setTimeout(() => {
        viewerHighlightTimer = null;
        attempt(tries + 1);
      }, 500);
    }
  };
  attempt(0);
}

function syncViewerProbeHighlight(analysis, { sticky = false } = {}) {
  const refs = probeComponentsFromAnalysis(analysis);
  if (!refs.length && sticky && analysis?.dm40Measuring === true) {
    // DM40A is still measuring but this one frame produced no accepted probe
    // pair (e.g. the VLM JSON failed or it was unsure).  Keep the last
    // confirmed component highlight instead of flashing it off every frame.
    return;
  }
  applyViewerHighlightComponents(refs);
}

function formatBbox(bbox) {
  if (!bbox) return '无可靠定位';
  return `x=${bbox.x}, y=${bbox.y}, w=${bbox.width}, h=${bbox.height}（0-1000 归一化）`;
}

// ----------------------------------------------------------------- UI state
function updateCameraUi() {
  const active = camera.active;
  refs.cameraChip.textContent = active ? `摄像头 · ${camera.label}` : '摄像头未连接';
  refs.cameraChip.className = `cv-chip ${active ? 'ok' : ''}`.trim();
  refs.videoWrap.classList.toggle('has-video', active);
  refs.placeholder.classList.toggle('hidden', active);
  if (!active) {
    refs.frameInfo.textContent = '尚无画面 · 拖动窗口可移动';
  }
  updateButtons();
}

function updateMonitorUi() {
  const enabled = state.monitor;
  refs.monitorToggle.classList.toggle('active', enabled);
  refs.monitorToggle.textContent = enabled ? '监控中' : '监控';
  refs.monitorToggle.title = enabled ? '暂停持续视觉监控' : '开启持续视觉监控';
  refs.monitorChip.textContent = enabled ? '持续监控中' : '监控关闭';
  refs.monitorChip.className = `cv-chip ${enabled ? 'ok' : ''}`.trim();
  const interval = state.config ? Math.round(state.config.monitorIntervalMs / 100) / 10 : 0.5;
  const monitorModel = state.config?.monitorModel || 'MiniCPM-V-4.7-1B';
  refs.monitorToggle.title = `${enabled ? '暂停' : '开启'}持续监控（约 ${interval}s，${monitorModel}）`;
  updateButtons();
}

function updateButtons() {
  const config = state.config;
  const visionReady = Boolean(config?.visionConfigured);
  const cameraActive = camera.active;
  const hasSession = Boolean(state.sessionId);
  const liveActive = Boolean(state.liveVideo?.active);
  refs.startLocal.disabled = state.startingCamera || cameraActive;
  refs.startDisplay.disabled = state.startingCamera || cameraActive;
  refs.stop.disabled = state.startingCamera || !cameraActive;
  refs.monitorToggle.disabled = !cameraActive || !hasSession || !visionReady || state.monitorBusy;
  refs.ask.disabled = !cameraActive || !hasSession || !visionReady || state.questionInFlight;
  refs.ask.textContent = state.questionInFlight ? '分析中…' : '提问分析';
  refs.realtimeToggle.disabled = !cameraActive || !hasSession || !visionReady;
  refs.realtimeToggle.textContent = liveActive ? '停止视频' : '实时视频';
  refs.realtimeToggle.classList.toggle('active', liveActive);
  refs.realtimeToggle.title = liveActive
    ? '停止 MiniCPM-V 实时视频片段分析'
    : '开始 MiniCPM-V 实时视频片段分析（video_url 连续片段）';
  refs.ask.title = visionReady ? '' : '后端未配置 MODELBEST_API_KEY';
  refs.monitorToggle.title = visionReady ? refs.monitorToggle.title : '后端未配置 MODELBEST_API_KEY';
  refs.startLocal.title = '启动本机摄像头（仅视频，不请求麦克风）';
  refs.startDisplay.title = '捕获已打开的松果 CAM 页面';
}

function updateFrameInfo() {
  if (!camera.active) {
    refs.frameInfo.textContent = '尚无画面 · 拖动窗口可移动';
    return;
  }
  const shot = state.lastSnapshot;
  const size = shot ? `${shot.width}×${shot.height}` : '等待截帧';
  const seq = state.lastFrameSeq ? ` · frame #${state.lastFrameSeq}` : '';
  const when = shot ? fmtTime(shot.capturedAt) : '--:--:--';
  const mode = state.monitor ? ' · 持续监控中' : '';
  const live = state.liveVideo?.active ? ' · 实时视频中' : '';
  refs.frameInfo.textContent = `最新画面 ${when} · ${size}${seq}${mode}${live}`;
}

function updateConfigHint() {
  if (!state.config) {
    showToast('Cloud Vision 后端尚未就绪：/api/vision/config 不可用', 'err', 7000);
    return;
  }
  if (!state.config.visionConfigured) {
    showToast('后端未配置 ModelBest：请在 .env 设置 MODELBEST_API_KEY 并重启', 'err', 8000);
  }
}

async function loadConfig() {
  try {
    state.config = await apiJson('/api/vision/config');
  } catch (error) {
    state.config = null;
    showToast(`视觉配置读取失败：${error.message}`, 'err', 7000);
  }
  if (state.config?.liveVideo?.fps) camera.sendFps = state.config.liveVideo.fps;
  updateConfigHint();
  updateMonitorUi();
  updateButtons();
}

// --------------------------------------------------------------- camera flow
function stopSnapshotLoop() {
  if (state.snapshotTimer) {
    clearInterval(state.snapshotTimer);
    state.snapshotTimer = null;
  }
}

function startSnapshotLoop() {
  stopSnapshotLoop();
  const interval = Math.max(500, Number(state.config?.snapshotIntervalMs) || 500);
  state.snapshotTimer = setInterval(() => {
    void pushLatestFrame();
  }, interval);
  void pushLatestFrame();
}

async function pushLatestFrame() {
  if (!camera.active || !state.sessionId || state.snapshotInFlight) return;
  state.snapshotInFlight = true;
  try {
    const shot = await camera.captureSnapshot(960, 0.8);
    state.lastSnapshot = shot;
    updateFrameInfo();
    if (!state.sessionId) return;
    const response = await apiJson(`/api/vision/sessions/${state.sessionId}/frame`, 'POST', {
      image: shot.dataUrl,
      capturedAt: shot.capturedAt,
      width: shot.width,
      height: shot.height,
    });
    state.lastFrameSeq = response.seq || state.lastFrameSeq;
    updateFrameInfo();
  } catch (error) {
    if (error.status === 404) {
      showToast('视觉会话已失效，请重新启动摄像头', 'err', 5000);
      return;
    }
    if (Date.now() - state.lastSnapshotErrorAt > 15000) {
      state.lastSnapshotErrorAt = Date.now();
      showToast(`截帧上传失败：${error.message}`, 'err', 4500);
    }
  } finally {
    state.snapshotInFlight = false;
  }
}

async function ensureSession() {
  if (state.sessionId) return;
  const data = await apiJson('/api/vision/sessions', 'POST', {});
  state.sessionId = data.sessionId;
  openEventSource(state.sessionId);
}

async function attachExternalCamera(stream, label) {
  if (!stream || state.startingCamera) return;
  syncViewerProbeHighlight(null);
  if (!state.config) await loadConfig();
  state.startingCamera = true;
  updateButtons();
  try {
    await camera.startExternalStream(stream, label);
    const frame = document.getElementById('cvWebrtcFrame');
    if (frame) frame.style.opacity = '0';
    if (frame) frame.style.pointerEvents = 'none';
    updateCameraUi();
    overlay.layout();
    await ensureSession();
    startSnapshotLoop();
    updateCameraUi();
    updateMonitorUi();
    updateFrameInfo();
    updateButtons();
    showToast(`${label} 已接入 AI 分析，可直接开启监控/提问。`, '', 2800);
  } catch (error) {
    showToast(`直连画面接入 AI 分析失败：${error.message || error}`, 'err', 6000);
  } finally {
    state.startingCamera = false;
    updateButtons();
  }
}
window.__hackflowsAttachCamStream = attachExternalCamera;

async function startCamera(kind) {
  if (state.startingCamera) return;
  syncViewerProbeHighlight(null);
  if (!state.config) await loadConfig();
  state.startingCamera = true;
  updateButtons();
  try {
    if (kind === 'local') await camera.startLocal();
    else await camera.startDisplayCapture();
    updateCameraUi();
    overlay.layout();
    await ensureSession();
    startSnapshotLoop();
    updateCameraUi();
    updateMonitorUi();
    updateFrameInfo();
    updateButtons();
    if (window.matchMedia('(max-width: 760px)').matches) {
      // Keep the compact dock on small screens; the user can still expand it.
    }
    showToast('摄像头已接入，截帧上传已开始。', '', 2500);
  } catch (error) {
    showToast(`摄像头接入失败：${error.message || error}`, 'err', 8000);
    await stopCameraInternal({ silent: true });
  } finally {
    state.startingCamera = false;
    updateButtons();
  }
}

async function handleCameraEnded(label) {
  showToast(`视频源已结束：${label}`, 'err', 5000);
  await stopCameraInternal({ silent: true });
}

async function stopCameraInternal({ silent = false } = {}) {
  stopSnapshotLoop();
  if (state.liveVideo) {
    try {
      state.liveVideo.stop();
    } catch {
      // ignore
    }
    state.liveVideo = null;
  }
  closeEventSource();
  camera.stop();
  const sessionId = state.sessionId;
  state.sessionId = null;
  state.monitor = false;
  state.snapshotInFlight = false;
  state.seenSeq = new Set();
  state.activeFindings = [];
  state.history = [];
  state.detail = null;
  state.pinned = null;
  state.selectedFindingId = null;
  state.lastSnapshot = null;
  state.lastFrameSeq = 0;
  state.liveState = null;
  state.liveResults = [];
  state.liveLogs = [];
  state.lastAnswerEntry = null;
  state.streamErrorShown = false;
  overlay.setActiveFindings([]);
  overlay.setPinned(null);
  refs.answer.innerHTML = '<div class="cv-empty">提问会立即截取当前画面并调用视觉模型。</div>';
  renderLiveResults();
  renderLiveLogs();
  renderLiveState(null);
  renderActiveList();
  renderHistory();
  renderDetail();
  updateCameraUi();
  updateMonitorUi();
  updateFrameInfo();
  updateButtons();
  if (sessionId) {
    try {
      await fetch(`/api/vision/sessions/${sessionId}`, { method: 'DELETE', keepalive: true });
    } catch {
      // The vision backend reaps idle sessions.
    }
  }
  syncViewerProbeHighlight(null);
  if (!silent) showToast('摄像头与视觉会话资源已释放', '', 2500);
}

async function setMonitorEnabled(enabled, { silent = false } = {}) {
  if (!state.sessionId) return false;
  if (!state.config?.visionConfigured) {
    if (!silent) showToast('后端未配置 MODELBEST_API_KEY，无法开始监控', 'err');
    return false;
  }
  if (state.monitorBusy) return state.monitor;
  state.monitorBusy = true;
  updateMonitorUi();
  try {
    const data = await apiJson(`/api/vision/sessions/${state.sessionId}/monitor`, 'POST', {
      enabled,
    });
    state.monitor = Boolean(data.monitor);
    if (state.monitor && !state.snapshotTimer) startSnapshotLoop();
    updateMonitorUi();
    updateFrameInfo();
    return state.monitor;
  } catch (error) {
    showToast(`切换监控失败：${error.message}`, 'err', 6000);
    return state.monitor;
  } finally {
    state.monitorBusy = false;
    updateMonitorUi();
  }
}

async function toggleMonitor() {
  if (!state.sessionId || state.monitorBusy) return;
  if (!state.monitor && state.liveVideo?.active) {
    state.liveVideo.stop();
    state.liveLogs.unshift({ time: Date.now(), type: '模式切换', detail: '已暂停实时视频，切换到截图监控' });
    renderLiveLogs();
  }
  await setMonitorEnabled(!state.monitor);
}

// ------------------------------------------------------------- server events
function switchVisionTab(tab) {
  state.activeTab = tab;
  for (const button of refs.tabs) button.classList.toggle('active', button.dataset.vtab === tab);
  for (const pane of refs.panes) pane.classList.toggle('active', pane.id === `cvPane${tab[0].toUpperCase()}${tab.slice(1)}`);
}

function toggleAnalysis(force) {
  const minimized = refs.dock.classList.contains('minimized');
  const expanded = refs.dock.classList.contains('expanded');
  const next = typeof force === 'boolean' ? force : minimized ? true : !expanded;
  refs.dock.classList.toggle('expanded', next);
  if (next) refs.dock.classList.remove('minimized');
  refs.toggleAnalysis.textContent = next ? '收起分析' : 'AI 分析';
  refs.toggleAnalysis.setAttribute('aria-expanded', String(next));
  requestAnimationFrame(() => {
    overlay.layout();
    updateButtons();
  });
  if (next) switchVisionTab(state.activeTab || 'alerts');
}

function openEventSource(sessionId) {
  if (state.eventSource) {
    try {
      state.eventSource.close();
    } catch {
      // ignore
    }
  }
  state.seenSeq = new Set();
  const source = new EventSource(`/api/vision/sessions/${sessionId}/events`);
  state.eventSource = source;
  for (const type of ['ready', 'status', 'analysis', 'alert', 'active', 'resolution', 'error']) {
    source.addEventListener(type, (event) => {
      if (state.eventSource !== source) return;
      handleServerEvent(type, event);
    });
  }
  source.onopen = () => {
    state.streamErrorShown = false;
  };
  source.onerror = () => {
    if (state.eventSource !== source) return;
    if (!state.streamErrorShown) {
      state.streamErrorShown = true;
      showToast('事件流连接中断，浏览器正在自动重连…', 'err', 5000);
    }
  };
}

function closeEventSource() {
  if (state.eventSource) {
    try {
      state.eventSource.close();
    } catch {
      // ignore
    }
    state.eventSource = null;
  }
}

function handleServerEvent(type, raw) {
  let event;
  try {
    event = JSON.parse(raw.data);
  } catch {
    return;
  }
  if (!event) return;
  if (type !== 'ready' && event.seq) {
    if (state.seenSeq.has(event.seq)) return;
    state.seenSeq.add(event.seq);
    if (state.seenSeq.size > 3000) {
      state.seenSeq = new Set(Array.from(state.seenSeq).slice(-1500));
    }
  }
  if (type === 'ready') return;
  if (type === 'status') {
    state.monitor = Boolean(event.monitor);
    if (event.frame) {
      state.lastFrameSeq = event.frame.seq || state.lastFrameSeq;
      updateFrameInfo();
    }
    updateMonitorUi();
    updateFrameInfo();
    return;
  }
  if (type === 'analysis') {
    if (event.history) upsertHistory(event.history);
    if (event.kind === 'video' && event.history) addLiveResult(event.history);
    else if (event.kind === 'monitor' && event.history) {
      // Transient monitor frames must not wipe a still-valid probe highlight
      // just because the 1B model failed to emit probes on this frame.
      syncViewerProbeHighlight(event.history.analysis, { sticky: true });
    } else if (event.kind === 'question' && event.history) {
      syncViewerProbeHighlight(event.history.analysis);
    }
    if (Array.isArray(event.activeFindings)) {
      state.activeFindings = event.activeFindings;
      overlay.setActiveFindings(state.activeFindings);
      renderActiveList();
    }
    updateFrameInfo();
    return;
  }
  if (type === 'alert') {
    const finding = event.finding || {};
    showToast(
      `${event.status === 'reopened' ? '异常再次出现' : '发现疑似异常'}：${finding.title || ''}`,
      'err',
      5500,
    );
    if (finding.id) {
      const index = state.activeFindings.findIndex((item) => item.id === finding.id);
      if (index >= 0) state.activeFindings[index] = { ...state.activeFindings[index], ...finding };
      overlay.setActiveFindings(state.activeFindings);
      renderActiveList();
    }
    return;
  }
  if (type === 'active') {
    if (Array.isArray(event.activeFindings)) {
      state.activeFindings = event.activeFindings;
      overlay.setActiveFindings(state.activeFindings);
      renderActiveList();
    }
    return;
  }
  if (type === 'resolution') {
    state.activeFindings = state.activeFindings.filter((item) => item.id !== event.findingId);
    overlay.setActiveFindings(state.activeFindings);
    renderActiveList();
    if (state.selectedFindingId === event.findingId && !state.pinned) {
      state.selectedFindingId = null;
    }
    showToast(`异常已恢复：${event.title || ''}`, 'ok', 3500);
    return;
  }
  if (type === 'error') {
    showToast(`模型/分析错误：${event.message || '未知错误'}`, 'err', 7000);
  }
}

// ------------------------------------------------------------- rendering list
function renderActiveList() {
  const findings = [...state.activeFindings].sort((a, b) => {
    const rank = (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9);
    if (rank !== 0) return rank;
    return String(b.lastSeen || '').localeCompare(String(a.lastSeen || ''));
  });
  refs.activeCount.textContent = String(findings.length);
  if (!findings.length) {
    refs.activeList.innerHTML = '<div class="cv-empty">暂无异常。持续监控会识别有画面证据的异常，并在此保持状态直到恢复。</div>';
    return;
  }
  refs.activeList.innerHTML = findings
    .map((finding) => {
      const confidence = typeof finding.confidence === 'number' ? `${Math.round(finding.confidence * 100)}%` : '--';
      return `<button class="cv-finding sev-${esc(finding.severity)} ${finding.id === state.selectedFindingId ? 'selected' : ''}" data-finding-id="${esc(finding.id)}" type="button">
        <div class="cv-finding-top"><span class="cv-finding-title">${esc(finding.title)}</span>${severityBadge(finding.severity)}</div>
        <div class="cv-finding-meta"><span>置信度 ${confidence}</span><span>持续中</span><span>最近 ${esc(fmtTime(finding.lastSeen))}</span>${finding.bbox ? '<span>有标注框</span>' : '<span>无标注框</span>'}</div>
      </button>`;
    })
    .join('');
  for (const button of refs.activeList.querySelectorAll('[data-finding-id]')) {
    button.addEventListener('click', () => selectActiveFinding(button.dataset.findingId));
  }
}

function renderHistory() {
  refs.historyCount.textContent = String(state.history.length);
  if (!state.history.length) {
    refs.history.innerHTML = '<div class="cv-empty">暂无分析记录。持续监控与用户提问的结果都会保存在这里。</div>';
    return;
  }
  refs.history.innerHTML = state.history
    .map((entry) => {
      const analysis = entry.analysis || {};
      const count = Array.isArray(analysis.findings) ? analysis.findings.length : 0;
      const selected = state.pinned?.analysisId === entry.analysisId ? 'selected' : '';
      const typeLabel = kindLabel(entry.kind);
      return `<button class="cv-history-card ${selected}" data-analysis-id="${esc(entry.analysisId)}" type="button">
        <div class="cv-history-top"><span><span class="cv-kind ${esc(entry.kind)}">${typeLabel}</span> ${esc(fmtTime(entry.timestamp))}</span><span>${count} 条发现</span></div>
        <div class="cv-history-summary">${esc(analysis.summary || '（无结论）')}</div>
        ${entry.question ? `<div class="cv-history-summary" style="color:#8bb6cb">Q: ${esc(entry.question)}</div>` : ''}
        <div class="cv-history-meta"><span>${esc(entry.model || '')}</span><span>上游 ${fmtMs(entry.latencyMs)}</span><span>总计 ${fmtMs(entry.totalLatencyMs)}</span></div>
      </button>`;
    })
    .join('');
  for (const button of refs.history.querySelectorAll('[data-analysis-id]')) {
    button.addEventListener('click', () => {
      const entry = state.history.find((item) => item.analysisId === button.dataset.analysisId);
      if (entry) selectHistory(entry);
    });
  }
}

function renderDetail() {
  const detail = state.detail;
  if (!detail) {
    refs.detail.innerHTML = '<div class="cv-empty">点击异常或分析记录查看详情</div>';
    return;
  }
  const analysis = detail.analysis;
  const finding = detail.finding;
  let html = '<div class="cv-detail-card">';
  if (analysis) {
    html += `<div class="cv-answer-label">${detail.kind === 'question' ? '提问分析' : detail.kind === 'video' ? '实时视频分析' : '分析记录'}${detail.entry ? ` · ${esc(fmtTime(detail.entry.timestamp))}` : ''}</div>`;
    html += `<div class="cv-detail-title">${esc(analysis.summary || '（无结论）')}</div>`;
    if (detail.entry?.question) {
      html += `<div class="cv-detail-row"><div class="k">问题</div><div class="v">${esc(detail.entry.question)}</div></div>`;
    }
    if (Array.isArray(analysis.observations) && analysis.observations.length) {
      html += `<div class="cv-detail-row"><div class="k">观察</div><div class="v">${analysis.observations.map((item) => `· ${esc(item)}`).join('<br>')}</div></div>`;
    }
    if (Array.isArray(analysis.limitations) && analysis.limitations.length) {
      html += `<div class="cv-detail-row"><div class="k">局限</div><div class="v">${analysis.limitations.map((item) => `· ${esc(item)}`).join('<br>')}</div></div>`;
    }
    if (Array.isArray(analysis.findings) && analysis.findings.length) {
      html += '<div>';
      for (const item of analysis.findings) {
        html += `<button class="cv-answer-finding" data-detail-finding="${esc(item.id)}" type="button">${severityBadge(item.severity)} ${esc(item.title)}${item.bbox ? '（可定位）' : ''}</button>`;
      }
      html += '</div>';
    }
    html += probeListHtml(analysis);
  }
  if (finding) {
    html += `<div class="cv-detail-title" style="margin-top:8px">${severityBadge(finding.severity)} ${esc(finding.title)}</div>`;
    const confidence = typeof finding.confidence === 'number' ? `${Math.round(finding.confidence * 100)}%` : '--';
    html += `<div class="cv-detail-row"><div class="k">置信度</div><div class="v">${confidence}</div></div>`;
    html += `<div class="cv-detail-row"><div class="k">位置</div><div class="v">${esc(formatBbox(finding.bbox))}</div></div>`;
    if (finding.detail) html += `<div class="cv-detail-row"><div class="k">说明</div><div class="v">${esc(finding.detail)}</div></div>`;
    if (finding.evidence) html += `<div class="cv-detail-row"><div class="k">视觉证据</div><div class="v">${esc(finding.evidence)}</div></div>`;
    if (finding.recommendation) html += `<div class="cv-detail-row"><div class="k">建议</div><div class="v">${esc(finding.recommendation)}</div></div>`;
    html += `<div class="cv-detail-row"><div class="k">状态</div><div class="v">${esc(detail.context || (detail.kind === 'question' ? '提问发现' : '活动异常'))}${finding.id ? ` · ${esc(finding.id)}` : ''}${finding.firstSeen ? ` · 首次 ${esc(fmtTime(finding.firstSeen))}` : ''}</div></div>`;
    html += '<div class="cv-answer-meta">以上为视觉层面的疑似发现，不等同于已确认的电路故障。</div>';
  }
  if (!finding && analysis && !(analysis.findings || []).length) {
    html += '<div class="cv-detail-row"><div class="k">发现</div><div class="v">本次分析没有可定位的发现。</div></div>';
  }
  html += '</div>';
  refs.detail.innerHTML = html;
  for (const button of refs.detail.querySelectorAll('[data-detail-finding]')) {
    button.addEventListener('click', () => {
      if (!detail.analysis) return;
      const target = (detail.analysis.findings || []).find((item) => item.id === button.dataset.detailFinding);
      if (!target) return;
      state.detail = { ...detail, finding: target, context: findingContext(detail.kind) };
      state.selectedFindingId = target.id;
      overlay.selectFinding(target.id);
      renderDetail();
      renderActiveList();
    });
  }
}

function findActiveFinding(id) {
  return state.activeFindings.find((item) => item.id === id) || null;
}

function setPinned(entry, { focusFinding = null } = {}) {
  state.pinned = entry;
  overlay.setPinned(entry.analysis, {
    analysisId: entry.analysisId,
    kind: entry.kind,
    entry,
  });
  const target = focusFinding || (entry.analysis.findings || []).find((item) => item.bbox) || null;
  state.selectedFindingId = target?.id || null;
  if (target) overlay.selectFinding(target.id);
  state.detail = {
    finding: target,
    analysis: entry.analysis,
    entry,
    kind: entry.kind,
    context: findingContext(entry.kind),
  };
  renderActiveList();
  renderHistory();
  renderDetail();
  syncViewerProbeHighlight(entry.analysis);
}

function clearPinned() {
  state.pinned = null;
  state.selectedFindingId = null;
  state.detail = null;
  overlay.setPinned(null);
  renderActiveList();
  renderHistory();
  renderDetail();
  syncViewerProbeHighlight(null);
}

function selectHistory(entry) {
  setPinned(entry);
  toggleAnalysis(true);
  switchVisionTab('alerts');
}

function selectActiveFinding(id) {
  const finding = findActiveFinding(id);
  if (!finding) return;
  if (state.pinned) {
    state.pinned = null;
    overlay.setPinned(null);
    renderHistory();
  }
  state.selectedFindingId = id;
  state.detail = { finding, context: '活动异常' };
  overlay.selectFinding(id);
  renderActiveList();
  renderDetail();
}

function handleOverlaySelect(finding, pinnedMeta) {
  if (pinnedMeta?.analysis) {
    state.detail = {
      finding,
      analysis: pinnedMeta.analysis,
      entry: pinnedMeta.entry || null,
      kind: pinnedMeta.kind,
      context: pinnedMeta.kind === 'question' ? '提问发现' : '分析记录发现',
    };
    state.selectedFindingId = finding.id;
    overlay.selectFinding(finding.id);
  } else {
    const active = findActiveFinding(finding.id) || finding;
    state.detail = { finding: active, context: '活动异常' };
    state.selectedFindingId = active.id;
    overlay.selectFinding(active.id);
  }
  toggleAnalysis(true);
  switchVisionTab('alerts');
  renderDetail();
  renderActiveList();
}

function upsertHistory(entry) {
  if (!entry || !entry.analysisId || !entry.analysis) return;
  const index = state.history.findIndex((item) => item.analysisId === entry.analysisId);
  if (index >= 0) state.history[index] = entry;
  else state.history.unshift(entry);
  state.history.sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
  if (state.history.length > 300) state.history.length = 300;
  renderHistory();
}

// ---------------------------------------------------------------- answer flow
function showAnswer(entry) {
  state.lastAnswerEntry = entry;
  const analysis = entry.analysis || {};
  let html = '<div class="cv-answer-card">';
  html += `<div class="cv-answer-label">${analysisLabel(entry.kind)} · ${esc(entry.analysisId || '')}</div>`;
  html += `<div class="cv-answer-summary">${esc(analysis.summary || '')}</div>`;
  if (Array.isArray(analysis.observations) && analysis.observations.length) {
    html += `<ul class="cv-answer-observations">${analysis.observations.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>`;
  }
  if (Array.isArray(analysis.findings) && analysis.findings.length) {
    for (const finding of analysis.findings) {
      html += `<button class="cv-answer-finding" data-answer-finding="${esc(finding.id)}" type="button">${severityBadge(finding.severity)} ${esc(finding.title)}${finding.bbox ? '（可定位）' : ''}</button>`;
    }
  }
  html += probeListHtml(analysis);
  if (Array.isArray(analysis.limitations) && analysis.limitations.length) {
    html += `<div class="cv-answer-meta">局限：${esc(analysis.limitations.join('；'))}</div>`;
  }
  html += `<div class="cv-answer-meta">${analysisLabel(entry.kind)} · ${esc(fmtTime(entry.timestamp))} · ${esc(entry.model || '')} · 上游 ${fmtMs(entry.latencyMs)} · 总计 ${fmtMs(entry.totalLatencyMs)} · 后端已校验 JSON</div>`;
  html += '</div>';
  refs.answer.innerHTML = html;
  for (const button of refs.answer.querySelectorAll('[data-answer-finding]')) {
    button.addEventListener('click', () => {
      const finding = (analysis.findings || []).find((item) => item.id === button.dataset.answerFinding);
      if (!finding) return;
      setPinned(entry, { focusFinding: finding });
      toggleAnalysis(true);
      switchVisionTab('alerts');
    });
  }
  syncViewerProbeHighlight(analysis);
}

function showAnswerError(message) {
  refs.answer.innerHTML = `<div class="cv-answer-card"><div class="cv-answer-label">分析失败</div><div class="cv-answer-summary">${esc(message)}</div><div class="cv-answer-meta">模型输出未通过校验或接口调用失败，因此不会绘制到画面上。</div></div>`;
}

async function askQuestion() {
  if (state.questionInFlight) return;
  const question = refs.question.value.trim();
  if (!question) {
    showToast('请输入问题', 'err');
    return;
  }
  if (!camera.active || !state.sessionId) {
    showToast('请先启动摄像头', 'err');
    return;
  }
  if (!state.config?.visionConfigured) {
    showToast('后端未配置 MODELBEST_API_KEY，无法分析', 'err');
    return;
  }
  state.questionInFlight = true;
  updateButtons();
  try {
    const shot = await camera.captureSnapshot(960, 0.8);
    state.lastSnapshot = shot;
    updateFrameInfo();
    const data = await apiJson(`/api/vision/sessions/${state.sessionId}/ask`, 'POST', {
      question,
      image: shot.dataUrl,
      capturedAt: shot.capturedAt,
      width: shot.width,
      height: shot.height,
    });
    const entry = data.entry || {
      analysisId: data.analysisId,
      kind: 'question',
      timestamp: new Date().toISOString(),
      question,
      analysis: data.analysis,
      latencyMs: data.latencyMs,
      totalLatencyMs: data.totalLatencyMs,
      model: data.model,
    };
    upsertHistory(entry);
    setPinned(entry);
    showAnswer(entry);
    if (Array.isArray(data.activeFindings)) {
      state.activeFindings = data.activeFindings;
      overlay.setActiveFindings(state.activeFindings);
      renderActiveList();
    }
    refs.question.value = '';
    showToast('提问分析完成，已对照当前画面更新标注。', 'ok', 2800);
  } catch (error) {
    showAnswerError(error.message || String(error));
    showToast(`提问失败：${error.message || error}`, 'err', 7000);
  } finally {
    state.questionInFlight = false;
    updateButtons();
  }
}

// ----------------------------------------------------------------- live video
function addLiveLog(type, detail, level = 'info') {
  state.liveLogs.unshift({ time: Date.now(), type, detail: detail || '', level });
  if (state.liveLogs.length > 40) state.liveLogs.length = 40;
  renderLiveLogs();
}

function addLiveResult(entry) {
  if (!entry || !entry.analysisId) return;
  if (state.liveResults.some((item) => item.entry?.analysisId === entry.analysisId)) return;
  state.liveResults.unshift({ entry, receivedAt: Date.now() });
  if (state.liveResults.length > 30) state.liveResults.length = 30;
  renderLiveResults();
  syncViewerProbeHighlight(entry.analysis, { sticky: true });
}

function handleLiveClip(data) {
  const entry = data.entry;
  if (!entry) return;
  upsertHistory(entry);
  addLiveResult(entry);
  addLiveLog(
    '片段分析',
    `${entry.video?.durationMs ? Math.round(entry.video.durationMs) + ' ms · ' : ''}${entry.analysis?.summary || ''}`.slice(0, 120),
  );
  if (Array.isArray(data.activeFindings)) {
    state.activeFindings = data.activeFindings;
    overlay.setActiveFindings(state.activeFindings);
    renderActiveList();
  }
}

function handleLiveError(message) {
  addLiveLog('错误', message, 'error');
  // A single clip may fail MiniCPM JSON validation; the recorder immediately
  // continues with the next clip, so keep transient failures in the live log
  // instead of covering the camera picture with a toast.  Fatal recorder
  // failures (active is already false) still surface as a toast.
  const now = Date.now();
  if (!state.liveVideo?.active && (!state.liveErrorAt || now - state.liveErrorAt > 10000)) {
    state.liveErrorAt = now;
    showToast(`实时视频采集中断：${message}`, 'err', 5000);
  }
}

function renderLiveState(snapshot) {
  state.liveState = snapshot || null;
  const chip = refs.realtimeChip;
  if (!snapshot) {
    refs.rtState.innerHTML = '<div class="cv-empty">实时视频分析未开启</div>';
    chip.textContent = '实时视频关闭';
    chip.className = 'cv-chip';
    return;
  }
  const live = state.config?.liveVideo || {};
  const model = live.model || state.config?.videoModel || 'MiniCPM-V-4.7-1B';
  const statusText = !snapshot.active
    ? '已停止'
    : snapshot.uploading
      ? '录制中，等待/进行视频分析'
      : '录制中';
  const stateClass = snapshot.active ? (snapshot.uploading ? 'warn' : 'ok') : '';
  const rows = [
    ['状态', `<span class="${stateClass}">${esc(statusText)}</span>`],
    ['模型', esc(model)],
    ['片段', esc(`${Number(live.clipSeconds || 1.5).toFixed(1)} s @ ${live.fps || 5} fps`)],
    ['已录制', esc(snapshot.clipCount)],
    ['已分析', esc(snapshot.uploaded)],
    ['丢弃 / 待发', esc(`${snapshot.dropped} / ${snapshot.pending ? '1' : '0'}`)],
    ['上传中', esc(snapshot.uploading ? '是' : '否')],
    ['最近请求', esc(fmtMs(snapshot.lastLatencyMs))],
    ['封装', esc(snapshot.mime || '—')],
    ['最后错误', esc(snapshot.lastError || '—')],
  ];
  refs.rtState.innerHTML = rows
    .map(([k, v]) => `<div class="cv-kv-row"><div class="k">${k}</div><div class="v">${v}</div></div>`)
    .join('');
  if (!snapshot.active) {
    chip.textContent = '实时视频已停止';
    chip.className = 'cv-chip';
  } else if (snapshot.uploading) {
    chip.textContent = '实时视频分析中';
    chip.className = 'cv-chip warn';
  } else {
    chip.textContent = '实时视频录制中';
    chip.className = 'cv-chip ok';
  }
}

function renderLiveResults() {
  if (!state.liveResults.length) {
    refs.rtConversation.innerHTML = '<div class="cv-empty">开启后显示连续视频片段的分析结果</div>';
    return;
  }
  refs.rtConversation.innerHTML = state.liveResults
    .map(({ entry }) => {
      const analysis = entry.analysis || {};
      const findings = (analysis.findings || [])
        .map((finding) => `[${severityLabel(finding.severity)}] ${finding.title}`)
        .join('；');
      const video = entry.video || {};
      const probes = probeInlineText(analysis);
      return `<div class="cv-turn">
        <div class="cv-turn-q"><b>实时视频</b> ${esc(fmtTime(entry.timestamp))} · ${esc(analysisLabel(entry.kind))}</div>
        <div class="cv-turn-a">${esc(analysis.summary || '（无结论）')}${findings ? `<br><span class="cv-turn-q">${esc(findings)}</span>` : ''}${probes ? `<br><span class="cv-turn-q">表笔：${esc(probes)}</span>` : ''}</div>
        <div class="cv-turn-status">${video.durationMs ? `片段 ${Math.round(video.durationMs)} ms · ` : ''}${video.bytes ? `${Math.round(video.bytes / 1024)} KB · ` : ''}上游 ${fmtMs(entry.latencyMs)} · 总计 ${fmtMs(entry.totalLatencyMs)} <button class="cv-link" data-live-pin="${esc(entry.analysisId)}" type="button">固定结果</button></div>
      </div>`;
    })
    .join('');
  for (const button of refs.rtConversation.querySelectorAll('[data-live-pin]')) {
    button.addEventListener('click', () => {
      const hit = state.liveResults.find((item) => item.entry?.analysisId === button.dataset.livePin);
      if (!hit) return;
      setPinned(hit.entry);
      toggleAnalysis(true);
      switchVisionTab('alerts');
    });
  }
}

function renderLiveLogs() {
  if (!state.liveLogs.length) {
    refs.rtEvents.innerHTML = '<div class="cv-empty">尚无事件</div>';
    return;
  }
  refs.rtEvents.innerHTML = state.liveLogs
    .slice(0, 25)
    .map((item) => {
      const cls = item.level === 'error' ? 'err' : '';
      return `<div class="cv-event ${cls}" title="${esc(item.detail || '')}"><span class="t">${esc(fmtTime(item.time))}</span><span class="ty">${esc(item.type)}</span><span class="detail">${esc(item.detail || '')}</span></div>`;
    })
    .join('');
}

function startLiveVideo() {
  if (state.liveVideo?.active) return;
  if (!camera.active || !state.sessionId) {
    showToast('请先启动摄像头', 'err');
    return;
  }
  if (!state.config?.visionConfigured) {
    showToast('后端未配置 MODELBEST_API_KEY，无法开启实时视频', 'err');
    return;
  }
  const analyzer = new LiveVideoAnalyzer({
    camera,
    getSessionId: () => state.sessionId,
    getConfig: () => state.config,
    onClip: (data) => handleLiveClip(data),
    onState: (snapshot) => {
      state.liveState = snapshot;
      renderLiveState(snapshot);
      updateButtons();
    },
    onError: (message) => handleLiveError(message),
  });
  try {
    analyzer.start();
  } catch (error) {
    showToast(`实时视频启动失败：${error.message || error}`, 'err', 7000);
    return;
  }
  state.liveVideo = analyzer;
  state.liveResults = [];
  state.liveLogs = [];
  syncViewerProbeHighlight(null);
  addLiveLog('开始', '实时视频片段分析已开启');
  renderLiveResults();
  renderLiveState(analyzer.state);
  updateButtons();
  showToast('实时视频分析已开启，结果见“实时视频”标签页。', '', 3500);
}

async function toggleLiveVideo() {
  if (state.liveVideo?.active) {
    state.liveVideo.stop();
    addLiveLog('停止', '实时视频片段分析已停止');
    renderLiveState(state.liveState);
    updateButtons();
    return;
  }
  if (state.monitor) {
    await setMonitorEnabled(false, { silent: true });
    addLiveLog('模式切换', '已暂停截图监控，切换到实时视频');
  }
  startLiveVideo();
}

// -------------------------------------------------------------------- wiring
function wireEvents() {
  refs.startLocal.addEventListener('click', () => void startCamera('local'));
  refs.startDisplay.addEventListener('click', () => void startCamera('display'));
  refs.stop.addEventListener('click', () => void stopCameraInternal());
  refs.monitorToggle.addEventListener('click', () => void toggleMonitor());
  refs.realtimeToggle.addEventListener('click', () => void toggleLiveVideo());
  refs.ask.addEventListener('click', () => void askQuestion());
  refs.toggleAnalysis.addEventListener('click', () => toggleAnalysis());
  refs.question.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void askQuestion();
    }
  });
  for (const clearButton of [refs.clearPin, refs.clearPinAlerts]) {
    clearButton.addEventListener('click', () => {
      clearPinned();
      showToast('已回到实时标注', '', 1800);
    });
  }
  for (const tab of refs.tabs) {
    tab.addEventListener('click', () => switchVisionTab(tab.dataset.vtab));
  }
  refs.video.addEventListener('loadedmetadata', () => {
    updateCameraUi();
    overlay.layout();
    updateFrameInfo();
  });
  window.addEventListener('resize', () => overlay.layout());
  const viewerFrame = document.getElementById('viewer');
  if (viewerFrame) {
    viewerFrame.addEventListener('load', () => {
      // Auto-preview may reload the viewer after a new export; reapply the
      // latest probe highlight once the new viewer app is ready.
      setTimeout(() => {
        if (viewerHighlightTimer) {
          clearTimeout(viewerHighlightTimer);
          viewerHighlightTimer = null;
        }
        applyViewerHighlightComponents(viewerHighlightRefs);
      }, 300);
    });
  }
  window.addEventListener('pagehide', () => {
    const sessionId = state.sessionId;
    if (sessionId) {
      fetch(`/api/vision/sessions/${sessionId}`, { method: 'DELETE', keepalive: true }).catch(() => {});
    }
    if (state.liveVideo) {
      try {
        state.liveVideo.stop();
      } catch {
        // ignore
      }
    }
    camera.stop();
  });
}

async function init() {
  wireEvents();
  overlay.layout();
  renderLiveState(null);
  renderActiveList();
  renderHistory();
  renderDetail();
  renderLiveResults();
  renderLiveLogs();
  await loadConfig();
  updateCameraUi();
  updateMonitorUi();
  updateFrameInfo();
  updateButtons();
  if (new URLSearchParams(location.search).has('debug')) {
    window.__visionWorkbench = {
      state,
      camera,
      overlay,
      refs,
      probeListHtml,
      showAnswer,
      renderDetail,
      renderLiveResults,
      syncViewerProbeHighlight,
      applyViewerHighlightComponents,
      get3dViewerApi,
    };
  }
}

init().catch((error) => {
  showToast(`Cloud Vision 初始化失败：${error.message || error}`, 'err', 9000);
});
