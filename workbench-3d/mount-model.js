// Portable browser ES module for mounting the calibrated JLCEDA 3D viewer into Hackflows Workbench.
// Uses same-origin `/?embed=1` iframe + existing `window.__hackflowsViewer` bridge + shared `/inspector-ui.js`.
// Never modifies or duplicates the Three.js renderer, never embeds console.html, never writes outside its mount container.

import {
  createWorkbench3dSyncEngine,
  verifySnapshotMatch,
} from './sync-engine.js';
import { createEdaAdapter } from './eda-adapter.js';

const ACTIVE_MOUNTS = new WeakMap();
let mountSequence = 0;

const SHELL_STYLE_ID = 'hf3d-adapter-shell-style';
const SHELL_CSS = `
.hf3d-shell {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #0c121b;
  color: #e2edf8;
  font: 12.5px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  overflow: hidden;
  border-radius: 6px;
}
.hf3d-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 10px;
  background: #121b28;
  border-bottom: 1px solid #263448;
  flex-wrap: wrap;
}
.hf3d-bar-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
}
.hf3d-pill {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid #2f4258;
  background: #172334;
  color: #93c5fd;
  white-space: nowrap;
}
.hf3d-pill.ok { color: #54e5c6; border-color: rgba(84, 229, 198, 0.4); }
.hf3d-pill.warn { color: #fbbf24; border-color: rgba(251, 191, 36, 0.45); background: rgba(245, 158, 11, 0.12); }
.hf3d-pill.err { color: #fca5a5; border-color: rgba(248, 113, 113, 0.45); background: rgba(239, 68, 68, 0.12); }
.hf3d-btn {
  background: #1d2b3e;
  border: 1px solid #32465e;
  color: #e2edf8;
  border-radius: 5px;
  padding: 3px 8px;
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}
.hf3d-btn:hover:enabled { border-color: #54e5c6; color: #fff; }
.hf3d-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.hf3d-btn.active { background: #2563eb; border-color: #2563eb; color: #fff; }
.hf3d-banner {
  flex-shrink: 0;
  padding: 6px 10px;
  font-size: 11.5px;
  background: rgba(245, 158, 11, 0.14);
  border-bottom: 1px solid rgba(245, 158, 11, 0.4);
  color: #fde68a;
  display: none;
}
.hf3d-banner.show { display: block; }
.hf3d-body {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
  position: relative;
}
.hf3d-stage {
  flex: 1;
  min-width: 0;
  min-height: 0;
  position: relative;
  overflow: hidden;
}
.hf3d-frame {
  width: 100%;
  height: 100%;
  border: none;
  display: block;
}
.hf3d-inspector {
  width: 304px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: #131c29;
  border-left: 1px solid #263448;
  min-height: 0;
  overflow: hidden;
}
.hf3d-inspector.collapsed { display: none; }
.hf3d-insp-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 10px;
  background: #182334;
  border-bottom: 1px solid #263448;
  font-size: 12px;
  font-weight: 600;
}
.hf3d-insp-note {
  flex-shrink: 0;
  padding: 6px 10px;
  font-size: 11px;
  line-height: 1.45;
  color: #cbd5e1;
  background: rgba(59, 130, 246, 0.1);
  border-bottom: 1px solid #263448;
  display: none;
}
.hf3d-insp-note.show { display: block; }
.hf3d-insp-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 9px 10px 14px;
}
@media (max-width: 980px) {
  .hf3d-body { flex-direction: column; }
  .hf3d-inspector {
    width: 100%;
    height: 44%;
    border-left: none;
    border-top: 1px solid #263448;
  }
}
`;

function ensureStylesheet(inspectorCssUrl) {
  if (!document.getElementById(SHELL_STYLE_ID)) {
    const style = document.createElement('style');
    style.id = SHELL_STYLE_ID;
    style.textContent = SHELL_CSS;
    document.head.appendChild(style);
  }
  if (inspectorCssUrl && !document.querySelector(`link[data-hf3d-css="${inspectorCssUrl}"]`)) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = inspectorCssUrl;
    link.dataset.hf3dCss = inspectorCssUrl;
    document.head.appendChild(link);
  }
}

function validateSameOriginUrl(rawUrl, fallbackPath) {
  const url = new URL(rawUrl || fallbackPath, window.location.href);
  if (url.origin !== window.location.origin) {
    throw new Error(`3D 查看器仅允许同源接入，拒绝跨域地址: ${url.origin}`);
  }
  return url;
}

/**
 * Mount the calibrated 3D viewer into an empty `#model-slot` container and wire bidirectional
 * synchronization with the Hackflows Workbench host and optional JLCEDA Pro bridge.
 *
 * @param {object} options
 * @param {HTMLElement} options.container Target `#model-slot` element (restored empty on destroy)
 * @param {object} [options.host] Workbench host `{ getContext, subscribe, invoke }`
 * @param {object} [options.manifest] Expected exported manifest `{ project: { name, uuid }, pcbs: [{ uuid }], exportedAt }`
 * @param {string} [options.viewerUrl='/?embed=1'] Same-origin URL of standalone viewer
 * @param {string} [options.inspectorModuleUrl='/inspector-ui.js'] Same-origin URL of shared inspector renderer
 * @param {string} [options.inspectorCssUrl='/inspector-ui.css'] Same-origin URL of shared inspector CSS
 * @param {string} [options.bundleApiBase='/api/exports'] Same-origin bundle API prefix for snapshot verification
 * @param {boolean} [options.showInspector=true] Show docked collapsible attribute & net-trace panel inside the mount
 * @param {boolean} [options.hostSupportsClear=false] Set true only if host implements optional `viewer.clear`
 * @param {object} [options.eda] Optional EDA adapter config `{ mode: 'off'|'mock'|'injected', createEdaClient, client, baseUrl, mockOptions }`
 * @param {function} [options.onStateChange] Optional state listener for host UI badges/logs
 */
export function mountModel(options = {}) {
  const {
    container,
    host = null,
    manifest = null,
    viewerUrl = '/?embed=1',
    inspectorModuleUrl = '/inspector-ui.js',
    inspectorCssUrl = '/inspector-ui.css',
    bundleApiBase = '/api/exports',
    showInspector = true,
    hostSupportsClear = false,
    eda: edaConfig = { mode: 'off' },
    onStateChange = () => {},
  } = options;

  if (!container || !(container instanceof HTMLElement)) {
    throw new Error('mountModel 需要有效的 DOM 容器 (container)');
  }

  // Prevent duplicate mount leaks on the same container by cleanly tearing down prior mount first
  let replacedPrevious = false;
  if (ACTIVE_MOUNTS.has(container)) {
    try {
      ACTIVE_MOUNTS.get(container).destroy();
      replacedPrevious = true;
    } catch {}
  }

  const parsedViewerUrl = validateSameOriginUrl(viewerUrl, '/?embed=1');
  parsedViewerUrl.searchParams.set('embed', '1');
  const parsedInspectorModule = validateSameOriginUrl(inspectorModuleUrl, '/inspector-ui.js');
  const parsedInspectorCss = validateSameOriginUrl(inspectorCssUrl, '/inspector-ui.css');

  ensureStylesheet(parsedInspectorCss.pathname + parsedInspectorCss.search);

  const mountId = `hf3d-${++mountSequence}`;
  let destroyed = false;
  let boundIframeWindow = null;
  let renderInspectorFn = null;
  let resizeObserver = null;
  let unsubscribeHost = null;
  let loadedBundleManifest = null;
  let inspectorVisible = Boolean(showInspector);
  let switchAttemptedForProject = false;

  const sync = createWorkbench3dSyncEngine({
    mountId,
    hostSupportsClear,
  });

  let resolveReady;
  const ready = new Promise((resolve) => {
    resolveReady = resolve;
  });
  let readySettled = false;
  function settleReady(result) {
    if (readySettled) return;
    readySettled = true;
    resolveReady(result);
  }

  // ---- Build Isolated Sub-Container DOM ----
  container.replaceChildren();
  const shell = document.createElement('div');
  shell.className = 'hf3d-shell';
  shell.dataset.hf3dMountId = mountId;

  const topBar = document.createElement('div');
  topBar.className = 'hf3d-bar';

  const leftBar = document.createElement('div');
  leftBar.className = 'hf3d-bar-group';
  const snapPill = document.createElement('span');
  snapPill.className = 'hf3d-pill';
  snapPill.dataset.role = 'snapshot-pill';
  snapPill.textContent = '3D 模型 · 加载中…';

  const btnFit = document.createElement('button');
  btnFit.type = 'button';
  btnFit.className = 'hf3d-btn';
  btnFit.dataset.action = 'fit-board';
  btnFit.textContent = '整板';

  const btnToggleInsp = document.createElement('button');
  btnToggleInsp.type = 'button';
  btnToggleInsp.className = `hf3d-btn${inspectorVisible ? ' active' : ''}`;
  btnToggleInsp.dataset.action = 'toggle-inspector';
  btnToggleInsp.textContent = '属性与追线';

  const btnClearTop = document.createElement('button');
  btnClearTop.type = 'button';
  btnClearTop.className = 'hf3d-btn';
  btnClearTop.dataset.action = 'clear-3d';
  btnClearTop.textContent = '清空选区';
  btnClearTop.disabled = true;

  leftBar.append(snapPill, btnFit, btnToggleInsp, btnClearTop);

  const rightBar = document.createElement('div');
  rightBar.className = 'hf3d-bar-group';
  const edaPill = document.createElement('span');
  edaPill.className = 'hf3d-pill';
  edaPill.dataset.role = 'eda-pill';
  edaPill.textContent = 'EDA · 未启用';

  const btnLocateEda = document.createElement('button');
  btnLocateEda.type = 'button';
  btnLocateEda.className = 'hf3d-btn';
  btnLocateEda.dataset.action = 'locate-eda';
  btnLocateEda.textContent = '定位到 EDA';
  btnLocateEda.disabled = true;

  if (edaConfig?.mode && edaConfig.mode !== 'off') {
    rightBar.append(edaPill, btnLocateEda);
  }

  topBar.append(leftBar, rightBar);

  const banner = document.createElement('div');
  banner.className = 'hf3d-banner';
  banner.dataset.role = 'mismatch-banner';

  const body = document.createElement('div');
  body.className = 'hf3d-body';

  const stage = document.createElement('div');
  stage.className = 'hf3d-stage';
  const iframe = document.createElement('iframe');
  iframe.className = 'hf3d-frame';
  iframe.title = 'Hackflows 3D 硬件查看器';
  iframe.src = parsedViewerUrl.pathname + parsedViewerUrl.search;
  stage.appendChild(iframe);

  const inspAside = document.createElement('aside');
  inspAside.className = `hf3d-inspector${inspectorVisible ? '' : ' collapsed'}`;
  inspAside.dataset.role = 'docked-inspector';

  const inspHead = document.createElement('div');
  inspHead.className = 'hf3d-insp-head';
  const inspTitle = document.createElement('span');
  inspTitle.textContent = '器件属性与追线';
  const inspBadge = document.createElement('span');
  inspBadge.className = 'hf3d-pill';
  inspBadge.dataset.role = 'selected-pill';
  inspBadge.textContent = '未选中';
  inspHead.append(inspTitle, inspBadge);

  const inspNote = document.createElement('div');
  inspNote.className = 'hf3d-insp-note';
  inspNote.dataset.role = 'sync-note';

  const inspScroll = document.createElement('div');
  inspScroll.className = 'hf3d-insp-scroll';
  const inspContent = document.createElement('div');
  inspContent.dataset.role = 'inspector-content';
  inspContent.textContent = '正在加载 3D 模型…';
  inspScroll.appendChild(inspContent);

  inspAside.append(inspHead, inspNote, inspScroll);
  body.append(stage, inspAside);
  shell.append(topBar, banner, body);
  container.appendChild(shell);

  // Dynamically import same-origin shared inspector renderer (reuses viewer-prototype/public/inspector-ui.js)
  import(parsedInspectorModule.href)
    .then((mod) => {
      if (destroyed) return;
      renderInspectorFn = mod.renderInspectorContent;
      renderDockedInspector();
    })
    .catch((err) => {
      if (!destroyed) {
        inspContent.textContent = `属性面板模块加载失败: ${err.message}`;
      }
    });

  function getViewerApi() {
    if (destroyed) return null;
    try {
      const win = iframe.contentWindow;
      if (!win || win.location.origin !== window.location.origin) return null;
      return win.__hackflowsViewer || null;
    } catch {
      return null;
    }
  }

  // ---- EDA Bridge Adapter (Default off or mock; optional real createEdaClient injection) ----
  const eda = createEdaAdapter({
    mode: edaConfig?.mode || 'off',
    manifest,
    client: edaConfig?.client || null,
    createEdaClient: edaConfig?.createEdaClient || null,
    baseUrl: edaConfig?.baseUrl || '/api/eda',
    mockOptions: edaConfig?.mockOptions || {},
    onStateChange: () => {
      updateChromeUi();
      notifyOuter();
    },
    onInboundSelect: (ref) => {
      if (destroyed) return;
      const syncSt = sync.getState();
      if (!syncSt.snapshotVerified) return;
      const api = getViewerApi();
      if (!api) {
        sync.requestFocus(ref, { focus: true, source: 'eda' });
        return;
      }
      // Inbound EDA selection focuses 3D cleanly without auto-calling locate or host.invoke
      api.switchTab?.('3d');
      api.selectComponent(ref, { focus: true, source: 'eda' });
    },
  });

  function updateChromeUi() {
    if (destroyed) return;
    const syncSt = sync.getState();
    const edaSt = eda.getState();

    // Snapshot pill & mismatch banner
    if (!syncSt.modelReady) {
      snapPill.className = 'hf3d-pill';
      snapPill.textContent = '3D 模型 · 加载中…';
      banner.classList.remove('show');
    } else if (syncSt.snapshotVerified) {
      snapPill.className = 'hf3d-pill ok';
      const labelName = loadedBundleManifest?.project?.name || manifest?.project?.name || getViewerApi()?.getState?.().projectName || '已核验';
      snapPill.textContent = `真实导出 3D · ${labelName}`;
      banner.classList.remove('show');
    } else {
      snapPill.className = 'hf3d-pill warn';
      snapPill.textContent = '3D 快照不匹配（仅独立查看）';
      banner.textContent = syncSt.snapshotMessage || '当前 3D 快照与主工作台预期工程不一致，已禁用双向联动与 EDA 定位。';
      banner.classList.add('show');
    }

    // Selected badge & clear button
    inspBadge.textContent = syncSt.selectedDesignator
      ? (syncSt.activeNet ? `${syncSt.selectedDesignator} · ${syncSt.activeNet}` : syncSt.selectedDesignator)
      : '未选中';
    inspBadge.className = `hf3d-pill${syncSt.selectedDesignator ? ' ok' : ''}`;
    btnClearTop.disabled = !syncSt.selectedDesignator && !syncSt.activeNet;

    // Sync separation note (non-TP U1 vs host TP4, or host v1 clear retention)
    if (syncSt.clearNote) {
      inspNote.textContent = syncSt.clearNote;
      inspNote.classList.add('show');
    } else if (syncSt.hostRef && syncSt.selectedDesignator === syncSt.hostRef) {
      inspNote.textContent = `与主工作台测点已同步：${syncSt.hostRef}（${syncSt.hostStepId || '—'}）`;
      inspNote.classList.add('show');
    } else {
      inspNote.textContent = '';
      inspNote.classList.remove('show');
    }

    // EDA status pill & explicit locate button
    if (edaConfig?.mode && edaConfig.mode !== 'off') {
      edaPill.textContent = edaSt.statusLabel;
      if (edaSt.versionMismatch || edaSt.outcome?.state === 'failed' || edaSt.outcome?.state === 'timeout') {
        edaPill.className = 'hf3d-pill err';
      } else if (!edaSt.online || edaSt.outcome?.state === 'queued' || edaSt.outcome?.state === 'pending') {
        edaPill.className = 'hf3d-pill warn';
      } else {
        edaPill.className = 'hf3d-pill ok';
      }
      btnLocateEda.disabled = !edaSt.canLocate || !syncSt.selectedDesignator || !syncSt.snapshotVerified;
    }
  }

  function renderDockedInspector() {
    if (destroyed || !renderInspectorFn) return;
    const api = getViewerApi();
    if (!api?.getInspectorPayload) return;
    const payload = api.getInspectorPayload();
    const actions = api.getInspectorActions();
    renderInspectorFn(inspContent, payload, actions);
  }

  function notifyOuter() {
    if (destroyed) return;
    try {
      onStateChange(getState());
    } catch {}
  }

  async function executeSyncActions(actions = []) {
    if (destroyed) return;
    const api = getViewerApi();
    for (const act of actions) {
      if (destroyed) break;
      if (act.type === 'viewer.select' && api) {
        api.switchTab?.('3d');
        api.selectComponent(act.ref, { focus: act.focus !== false, source: act.source || 'host' });
      } else if (act.type === 'viewer.clear' && api) {
        api.clearSelection({ source: act.source || 'clear' });
      } else if (act.type === 'host.invoke' && host && typeof host.invoke === 'function') {
        try {
          const res = await host.invoke(act.name, act.args, act.request_id);
          if (destroyed) break;
          if (!res?.ok && act.name === 'viewer.focus') {
            // Clear pending invoke marker if host rejected the call
            sync.handleHostEvent({ type: 'host.invoke.rejected', data: res });
          }
        } catch {}
      }
    }
    updateChromeUi();
    renderDockedInspector();
    notifyOuter();
  }

  async function verifyAndActivateLoadedModel() {
    if (destroyed) return;
    const api = getViewerApi();
    if (!api) return;
    const st = api.getState();
    if (!st?.modelLoaded) return;

    const expectedProjectName = String(manifest?.project?.name || manifest?.projectName || '').trim();
    const loadedProjectId = String(st.projectId || '').trim();

    // Never assume the first auto-loaded bundle in /api/projects is the right one:
    // if bundleSelect in iframe has a matching option for expectedProjectName, switch once!
    if (
      expectedProjectName &&
      !switchAttemptedForProject &&
      String(st.projectName || loadedProjectId).toLowerCase() !== expectedProjectName.toLowerCase()
    ) {
      try {
        const sel = iframe.contentDocument?.getElementById('bundleSelect');
        const matchOpt = sel
          ? Array.from(sel.options).find(
              (o) =>
                o.value.toLowerCase() === expectedProjectName.toLowerCase() ||
                o.textContent.toLowerCase().startsWith(expectedProjectName.toLowerCase()),
            )
          : null;
        if (matchOpt && sel.value !== matchOpt.value) {
          switchAttemptedForProject = true;
          sel.value = matchOpt.value;
          sel.dispatchEvent(new Event('change'));
          return;
        }
      } catch {}
    }

    // Fetch actual loaded bundle manifest from same-origin API for strict UUID + exportedAt verification
    let actualManifest = null;
    if (loadedProjectId) {
      try {
        const res = await fetch(`${bundleApiBase}/${encodeURIComponent(loadedProjectId)}/bundle`);
        if (res.ok) {
          const bundle = await res.json();
          actualManifest = bundle?.manifest || null;
        }
      } catch {}
    }
    if (destroyed) return;
    // The active folder may have been replaced between iframe load and HTTP verification.
    if (st.edaContext && actualManifest && (st.edaContext.project !== actualManifest.project?.uuid ||
        st.edaContext.pcb !== actualManifest.pcbs?.[0]?.uuid || st.edaContext.version !== actualManifest.exportedAt)) {
      actualManifest = null;
    }
    loadedBundleManifest = actualManifest;

    const verification = verifySnapshotMatch(manifest, {
      projectId: loadedProjectId,
      projectName: st.projectName,
      manifest: actualManifest,
    });

    const { actions } = sync.setModelReady(verification);
    eda.setSnapshotVerified(verification.ok, verification.message);
    if (verification.ok && edaConfig?.mode && edaConfig.mode !== 'off') {
      eda.start();
    }

    await executeSyncActions(actions);
    updateChromeUi();
    renderDockedInspector();
    notifyOuter();
    settleReady({ ok: true, snapshotVerified: verification.ok, verification, state: getState() });
  }

  // ---- Event Listeners (Strictly Origin & Window Identity Checked) ----
  function onIframeSelectionChange(ev) {
    if (destroyed || ev.currentTarget !== iframe.contentWindow) return;
    const detail = ev.detail || {};
    const { actions } = sync.handleViewerSelection(detail);
    executeSyncActions(actions);
  }

  function onIframeModelLoaded(ev) {
    if (destroyed || ev.currentTarget !== iframe.contentWindow) return;
    verifyAndActivateLoadedModel();
  }

  function onWindowMessage(ev) {
    if (destroyed) return;
    // Strict origin + window identity guard
    if (ev.origin !== window.location.origin) return;
    if (!iframe.contentWindow || ev.source !== iframe.contentWindow) return;
    if (ev.data?.type === 'hackflows:selection-change') {
      const { actions } = sync.handleViewerSelection(ev.data.detail || {});
      executeSyncActions(actions);
    }
  }

  function bindIframeEvents() {
    if (destroyed) return;
    let win;
    try {
      win = iframe.contentWindow;
      if (!win || win.location.origin !== window.location.origin) return;
    } catch {
      return;
    }
    if (boundIframeWindow && boundIframeWindow !== win) {
      try {
        boundIframeWindow.removeEventListener('hackflows:selection-change', onIframeSelectionChange);
        boundIframeWindow.removeEventListener('hackflows:model-loaded', onIframeModelLoaded);
      } catch {}
    }
    boundIframeWindow = win;
    win.addEventListener('hackflows:selection-change', onIframeSelectionChange);
    win.addEventListener('hackflows:model-loaded', onIframeModelLoaded);

    if (win.__hackflowsViewer?.getState?.().modelLoaded) {
      verifyAndActivateLoadedModel();
    }
  }

  iframe.addEventListener('load', bindIframeEvents);
  window.addEventListener('message', onWindowMessage);

  // ---- Toolbar Button Actions ----
  btnFit.addEventListener('click', () => {
    const api = getViewerApi();
    if (!api) return;
    api.switchTab?.('3d');
    const st = api.getState();
    api.setCameraPreset?.(st.materialMode === 'reference' ? 'reference' : 'iso');
  });

  btnToggleInsp.addEventListener('click', () => {
    inspectorVisible = !inspectorVisible;
    inspAside.classList.toggle('collapsed', !inspectorVisible);
    btnToggleInsp.classList.toggle('active', inspectorVisible);
    requestAnimationFrame(() => getViewerApi()?.resize?.());
  });

  btnClearTop.addEventListener('click', () => {
    clear();
  });

  // Explicit user click ONLY triggers outbound EDA locate
  btnLocateEda.addEventListener('click', () => {
    const ref = sync.getState().selectedDesignator;
    if (ref) locateInEda(ref);
  });

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      if (!destroyed) getViewerApi()?.resize?.();
    });
    resizeObserver.observe(shell);
  }

  // ---- Subscribe to Workbench Host ----
  if (host && typeof host.subscribe === 'function') {
    unsubscribeHost = host.subscribe((ev) => {
      if (destroyed) return;
      const { actions } = sync.handleHostEvent(ev);
      if (actions.length > 0) {
        executeSyncActions(actions);
      } else {
        updateChromeUi();
        notifyOuter();
      }
    });
  }
  if (host && typeof host.getContext === 'function') {
    Promise.resolve(host.getContext())
      .then((ctx) => {
        if (destroyed || !ctx) return;
        const { actions } = sync.hydrateHostContext(ctx);
        executeSyncActions(actions);
      })
      .catch(() => {});
  }

  // ---- Public Imperative Methods ----
  async function focus(ref, opts = {}) {
    if (destroyed) return { ok: false, error: 'DESTROYED' };
    const res = sync.requestFocus(ref, { focus: opts.focus !== false, source: opts.source || 'host' });
    if (res.actions.length > 0) {
      await executeSyncActions(res.actions);
    }
    return {
      ok: !res.blockedBySnapshot,
      queued: Boolean(res.queued),
      blockedBySnapshot: Boolean(res.blockedBySnapshot),
      state: getState(),
    };
  }

  async function clear() {
    if (destroyed) return { ok: false, error: 'DESTROYED' };
    const res = sync.requestClear({ source: 'clear' });
    if (res.actions.length > 0) {
      await executeSyncActions(res.actions);
    } else {
      updateChromeUi();
      renderDockedInspector();
      notifyOuter();
    }
    return { ok: true, state: getState() };
  }

  function selectNet(netName, padNumber = null) {
    if (destroyed) return false;
    const api = getViewerApi();
    if (!api) return false;
    api.toggleNet?.(netName, padNumber);
    return true;
  }

  function focusNet(netName) {
    if (destroyed) return null;
    return getViewerApi()?.focusNet?.(netName) || null;
  }

  function setXray(enabled) {
    if (destroyed) return;
    getViewerApi()?.setXray?.(Boolean(enabled));
  }

  function setCameraPreset(preset) {
    if (destroyed) return;
    getViewerApi()?.setCameraPreset?.(preset);
  }

  function setMaterialMode(mode) {
    if (destroyed) return;
    getViewerApi()?.setMaterialMode?.(mode);
  }

  function locateInEda(ref = sync.getState().selectedDesignator) {
    return eda.locate(ref);
  }

  function getState() {
    const api = getViewerApi();
    return {
      mountId,
      mounted: !destroyed,
      destroyed,
      replacedPrevious,
      sync: sync.getState(),
      viewer: api?.getState ? api.getState() : null,
      eda: eda.getState(),
      loadedManifest: loadedBundleManifest,
    };
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    ACTIVE_MOUNTS.delete(container);

    try { unsubscribeHost?.(); } catch {}
    unsubscribeHost = null;

    try { eda.destroy(); } catch {}
    try { resizeObserver?.disconnect(); } catch {}
    resizeObserver = null;

    window.removeEventListener('message', onWindowMessage);
    iframe.removeEventListener('load', bindIframeEvents);
    if (boundIframeWindow) {
      try {
        boundIframeWindow.removeEventListener('hackflows:selection-change', onIframeSelectionChange);
        boundIframeWindow.removeEventListener('hackflows:model-loaded', onIframeModelLoaded);
      } catch {}
      boundIframeWindow = null;
    }

    sync.destroy();
    // Restore `#model-slot` to a completely clean empty container per Hackflows-workbench contract
    container.replaceChildren();
    settleReady({ ok: false, destroyed: true, snapshotVerified: false });
  }

  const instance = Object.freeze({
    mountId,
    ready,
    focus,
    clear,
    selectNet,
    focusNet,
    setXray,
    setCameraPreset,
    setMaterialMode,
    locateInEda,
    getEdaAdapter: () => eda,
    getViewerApi,
    getState,
    destroy,
  });

  ACTIVE_MOUNTS.set(container, instance);
  updateChromeUi();
  return instance;
}
