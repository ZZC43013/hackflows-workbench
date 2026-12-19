// Optional JLCEDA Pro Bridge adapter for workbench-3d.
// Default mode is 'off' or 'mock' (test double); supports optional real `createEdaClient` injection.
// Strictly follows hackflows-eda-extension/WORKBENCH.md:
// - Single-board snapshot scope check (project.uuid, pcbs[0].uuid, exportedAt)
// - Inbound EDA selection focuses 3D without auto-writing back to EDA
// - Outbound locate ONLY triggered by explicit user click; tracks queued / pending / selected / failed / timeout / offline
// - Offline preserves independent 3D operation; version mismatch disables locate; destroy() stops all subscriptions.

export function extractEdaScope(manifest) {
  if (!manifest || typeof manifest !== 'object') {
    return { ok: false, reason: 'missing_manifest', message: '缺少快照 manifest，EDA 定位不可用。', scope: null };
  }
  const pcbs = Array.isArray(manifest.pcbs) ? manifest.pcbs : [];
  if (pcbs.length !== 1) {
    return {
      ok: false,
      reason: 'not_single_pcb',
      message: `EDA 桥接仅支持单板快照（当前 PCB 数：${pcbs.length}），已禁用定位。`,
      scope: null,
    };
  }
  const scope = {
    project: String(manifest.project?.uuid || '').trim(),
    pcb: String(pcbs[0]?.uuid || '').trim(),
    version: String(manifest.exportedAt || '').trim(),
  };
  if (!scope.project || !scope.pcb || !scope.version) {
    return {
      ok: false,
      reason: 'incomplete_scope',
      message: '快照缺少 project.uuid / pcbs[0].uuid / exportedAt，已禁用 EDA 定位。',
      scope: null,
    };
  }
  return { ok: true, reason: 'valid', message: '单板快照范围有效', scope };
}

/**
 * In-memory simulated EDA bridge client implementing the exact `createEdaClient` contract
 * from `hackflows-eda-extension/workbench.mjs` (`status`, `locate`, `watch`) without touching port 18456.
 */
export function createMockEdaClient(manifest, options = {}) {
  const checked = extractEdaScope(manifest);
  if (!checked.ok) {
    throw new Error(checked.message);
  }
  const expectedScope = checked.scope;
  const knownRefs = new Set((options.knownRefs || []).map((r) => String(r).toUpperCase()));
  const autoResolveMs = Number.isFinite(options.autoResolveMs) ? options.autoResolveMs : 450;

  let online = options.initialOnline !== false;
  let versionMismatch = Boolean(options.initialVersionMismatch);
  let nextOutcomeMode = options.defaultOutcomeMode || 'selected'; // 'selected' | 'failed' | 'timeout' | 'manual'
  let eventSeq = 0;
  let outcomeSeq = 0;
  let currentEvent = null;
  let currentOutcome = null;
  const watchers = new Set();
  const timers = new Set();

  function buildStatus() {
    return {
      apiVersion: 1,
      online,
      event: currentEvent ? { ...currentEvent } : null,
      outcome: currentOutcome ? { ...currentOutcome } : null,
      pending: Boolean(currentOutcome && currentOutcome.state === 'pending'),
      mode: 'mock',
      scope: { ...expectedScope },
    };
  }

  function notifyWatchers() {
    const snap = buildStatus();
    for (const w of watchers) {
      if (versionMismatch) {
        w.onError?.(Object.assign(new Error('EDA HTTP 409 (快照版本不匹配)'), { status: 409 }));
      } else {
        const changed = Boolean(snap.online && snap.event && snap.event.id !== w.lastEventId);
        if (snap.online && snap.event) w.lastEventId = snap.event.id;
        w.onStatus(snap, changed ? snap.event.ref : null);
      }
    }
  }

  function schedule(fn, ms) {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
    return t;
  }

  return {
    async status() {
      if (versionMismatch) {
        throw Object.assign(new Error('EDA HTTP 409 (快照版本不匹配)'), { status: 409 });
      }
      return buildStatus();
    },

    async locate(ref) {
      if (versionMismatch) {
        throw Object.assign(new Error('EDA HTTP 409 (快照版本不匹配)'), { status: 409 });
      }
      if (!online) {
        throw Object.assign(new Error('EDA HTTP 409 (EDA 离线)'), { status: 409 });
      }
      if (currentOutcome && currentOutcome.state === 'pending') {
        throw Object.assign(new Error('EDA HTTP 409 (已有在途定位指令)'), { status: 409 });
      }
      const clean = String(ref || '').trim();
      if (!clean || (knownRefs.size > 0 && !knownRefs.has(clean.toUpperCase()))) {
        throw Object.assign(new Error(`EDA HTTP 422 (未知位号 ${clean})`), { status: 422 });
      }

      const id = `mock-cmd-${++outcomeSeq}`;
      currentOutcome = {
        id,
        ref: clean,
        state: 'pending',
        zoomed: false,
        source: 'pcb',
        ts_ms: Date.now(),
      };
      const immediate = buildStatus();
      notifyWatchers();

      if (nextOutcomeMode !== 'manual' && autoResolveMs >= 0) {
        const resolveMode = nextOutcomeMode;
        schedule(() => {
          if (!currentOutcome || currentOutcome.id !== id) return;
          if (!online) {
            currentOutcome = null;
          } else if (resolveMode === 'selected') {
            currentOutcome = { ...currentOutcome, state: 'selected', zoomed: true };
          } else if (resolveMode === 'failed') {
            currentOutcome = { ...currentOutcome, state: 'failed', zoomed: false, error: '目标器件不在当前活动图页' };
          } else if (resolveMode === 'timeout') {
            currentOutcome = { ...currentOutcome, state: 'timeout', zoomed: false, error: '超过 4 秒未收到扩展回执' };
          }
          notifyWatchers();
        }, autoResolveMs);
      }

      return immediate;
    },

    watch(onStatus, onError = () => {}) {
      const entry = { onStatus, onError, lastEventId: null };
      watchers.add(entry);
      queueMicrotask(() => {
        if (!watchers.has(entry)) return;
        if (versionMismatch) {
          onError(Object.assign(new Error('EDA HTTP 409 (快照版本不匹配)'), { status: 409 }));
        } else {
          const snap = buildStatus();
          if (snap.online && snap.event) entry.lastEventId = snap.event.id;
          onStatus(snap, null);
        }
      });
      return () => {
        watchers.delete(entry);
      };
    },

    // ---- Test & Demo Driver Controls (Mock Only) ----
    simulateEdaSelect(ref) {
      if (!online) return false;
      const clean = String(ref || '').trim();
      if (!clean) {
        currentEvent = null;
      } else {
        currentEvent = { id: `mock-ev-${++eventSeq}`, ref: clean };
      }
      notifyWatchers();
      return true;
    },
    setOnline(nextOnline) {
      online = Boolean(nextOnline);
      if (!online) {
        currentOutcome = null;
      }
      notifyWatchers();
    },
    setVersionMismatch(mismatch) {
      versionMismatch = Boolean(mismatch);
      notifyWatchers();
    },
    setNextOutcomeMode(mode) {
      nextOutcomeMode = mode;
    },
    resolvePendingOutcome(finalState, { zoomed = finalState === 'selected', error = '' } = {}) {
      if (!currentOutcome) return false;
      currentOutcome = { ...currentOutcome, state: finalState, zoomed, error };
      notifyWatchers();
      return true;
    },
    getWatcherCount() {
      return watchers.size;
    },
    dispose() {
      for (const t of timers) clearTimeout(t);
      timers.clear();
      watchers.clear();
    },
  };
}

/**
 * Workbench EDA Bridge Coordinator wrapping either:
 * - `mode: 'off'` (default disabled)
 * - `mode: 'mock'` (simulated EDA test double)
 * - `mode: 'injected'` (optional real `createEdaClient` factory injected by main workbench)
 */
export function createEdaAdapter({
  mode = 'off', // 'off' | 'mock' | 'injected'
  manifest = null,
  client = null,
  createEdaClient = null,
  baseUrl = '/api/eda',
  mockOptions = {},
  onStateChange = () => {},
  onInboundSelect = () => {},
} = {}) {
  let destroyed = false;
  let stopWatch = null;
  let activeClient = null;
  let activeLocateInFlight = false;
  let queuedLocateRef = null;
  let lastDeliveredEventId = null;

  const state = {
    mode,
    enabled: false,
    online: false,
    snapshotValid: false,
    versionMismatch: false,
    canLocate: false,
    statusLabel: 'EDA · 未启用',
    lastError: null,
    lastInboundRef: null,
    outcome: null, // { id, ref, state: 'queued'|'pending'|'selected'|'failed'|'timeout', zoomed, error }
    history: [],
  };

  function pushState() {
    state.canLocate = Boolean(
      !destroyed &&
      state.enabled &&
      state.snapshotValid &&
      state.online &&
      !state.versionMismatch &&
      !(state.outcome && (state.outcome.state === 'pending' || state.outcome.state === 'queued')),
    );
    onStateChange(getState());
  }

  function getState() {
    return {
      ...state,
      outcome: state.outcome ? { ...state.outcome } : null,
      history: state.history.map((h) => ({ ...h })),
    };
  }

  function recordHistory(entry) {
    state.history.unshift({ ts_ms: Date.now(), ...entry });
    if (state.history.length > 20) state.history.pop();
  }

  function setSnapshotVerified(isVerified, reasonMessage = '') {
    if (destroyed) return;
    if (!isVerified) {
      state.versionMismatch = true;
      state.statusLabel = 'EDA · 快照不匹配（已禁用定位）';
      state.lastError = reasonMessage || '快照版本不一致';
      queuedLocateRef = null;
      pushState();
    } else if (state.snapshotValid) {
      state.versionMismatch = false;
      state.lastError = null;
      if (state.enabled) {
        state.statusLabel = state.online ? (state.mode === 'mock' ? 'EDA · 模拟已连接' : 'EDA · 已连接') : 'EDA · 离线（3D 可独立操作）';
      }
      pushState();
    }
  }

  function handleWatchStatus(data, changedRef) {
    if (destroyed) return;
    state.versionMismatch = false;
    state.lastError = null;
    state.online = Boolean(data?.online);

    if (!state.online) {
      if (state.outcome && state.outcome.state === 'pending') {
        state.outcome = null;
      }
      queuedLocateRef = null;
      state.statusLabel = 'EDA · 离线（3D 保持独立可用）';
      pushState();
      return;
    }

    // Track outcome updates by matching outcome.id (never auto-retry)
    if (data.outcome && state.outcome && data.outcome.id === state.outcome.id) {
      const prev = state.outcome.state;
      state.outcome = { ...data.outcome };
      if (prev !== data.outcome.state) {
        if (data.outcome.state === 'selected') {
          state.statusLabel = `EDA · 已选中 ${data.outcome.ref}${data.outcome.zoomed ? '（已缩放）' : ''}`;
          recordHistory({ type: 'outcome', ref: data.outcome.ref, state: 'selected', id: data.outcome.id });
        } else if (data.outcome.state === 'failed') {
          state.statusLabel = `EDA · 定位失败 ${data.outcome.ref}`;
          state.lastError = data.outcome.error || '定位失败';
          recordHistory({ type: 'outcome', ref: data.outcome.ref, state: 'failed', id: data.outcome.id, error: state.lastError });
        } else if (data.outcome.state === 'timeout') {
          state.statusLabel = `EDA · 指令已过期 (${data.outcome.ref})`;
          state.lastError = data.outcome.error || '指令超时过期';
          recordHistory({ type: 'outcome', ref: data.outcome.ref, state: 'timeout', id: data.outcome.id });
        }
      }
    } else if (!state.outcome || state.outcome.state !== 'pending') {
      state.statusLabel = state.mode === 'mock' ? 'EDA · 模拟已连接' : 'EDA · 已连接';
    }

    // Inbound EDA selection -> focus 3D (deduped by event.id, NEVER auto-calls locate!)
    const evId = data.event?.id || null;
    const inboundRef = changedRef || (evId && evId !== lastDeliveredEventId ? data.event?.ref : null);
    if (inboundRef && (!evId || evId !== lastDeliveredEventId)) {
      if (evId) lastDeliveredEventId = evId;
      state.lastInboundRef = inboundRef;
      recordHistory({ type: 'inbound_select', ref: inboundRef, eventId: evId });
      onInboundSelect(inboundRef, { eventId: evId, source: 'eda' });
    }

    pushState();
  }

  function handleWatchError(err) {
    if (destroyed) return;
    const status = err?.status;
    if (status === 409) {
      state.versionMismatch = true;
      state.statusLabel = 'EDA · 快照版本不匹配（已禁用定位）';
    } else {
      state.online = false;
      state.statusLabel = 'EDA · 离线或不可达（3D 可独立操作）';
    }
    state.lastError = err?.message || String(err);
    pushState();
  }

  function start() {
    if (destroyed) return getState();
    if (mode === 'off') {
      state.enabled = false;
      state.statusLabel = 'EDA · 未启用（仅 3D 独立模式）';
      pushState();
      return getState();
    }

    const scopeCheck = extractEdaScope(manifest);
    state.snapshotValid = scopeCheck.ok;
    if (!scopeCheck.ok) {
      state.enabled = false;
      state.versionMismatch = true;
      state.statusLabel = 'EDA · 快照无效（已禁用定位）';
      state.lastError = scopeCheck.message;
      pushState();
      return getState();
    }

    try {
      if (client) {
        activeClient = client;
      } else if (mode === 'mock') {
        activeClient = createMockEdaClient(manifest, mockOptions);
      } else if (mode === 'injected' && typeof createEdaClient === 'function') {
        activeClient = createEdaClient(manifest, baseUrl);
      } else {
        state.enabled = false;
        state.statusLabel = 'EDA · 未注入客户端（已关闭）';
        pushState();
        return getState();
      }

      state.enabled = true;
      state.statusLabel = mode === 'mock' ? 'EDA · 正在连接模拟桥…' : 'EDA · 正在连接…';
      stopWatch = activeClient.watch(handleWatchStatus, handleWatchError);
      pushState();
    } catch (err) {
      state.enabled = false;
      state.lastError = err?.message || String(err);
      state.statusLabel = `EDA · 初始化失败`;
      pushState();
    }
    return getState();
  }

  /**
   * Explicitly triggered by user clicking "定位到 EDA". Never called from selection callbacks.
   */
  async function locate(ref) {
    if (destroyed) {
      return { ok: false, error: 'DESTROYED', message: 'EDA 适配器已卸载' };
    }
    const clean = String(ref || '').trim();
    if (!clean) {
      return { ok: false, error: 'NO_REF', message: '请先在 3D 中选择器件后再定位' };
    }
    if (!state.enabled || !activeClient) {
      return { ok: false, error: 'DISABLED', message: 'EDA 适配未启用' };
    }
    if (!state.snapshotValid || state.versionMismatch) {
      return { ok: false, error: 'VERSION_MISMATCH', message: '当前快照与 EDA 版本不匹配，已禁用定位' };
    }
    if (!state.online) {
      return { ok: false, error: 'OFFLINE', message: 'EDA 离线，已保留 3D 独立操作，未发送定位' };
    }

    // Queue one locate request if a previous HTTP locate call is still in-flight (never auto-retries failed ones)
    if (activeLocateInFlight) {
      queuedLocateRef = clean;
      state.outcome = { id: null, ref: clean, state: 'queued', zoomed: false };
      state.statusLabel = `EDA · 排队中 (${clean})`;
      recordHistory({ type: 'queued', ref: clean });
      pushState();
      return { ok: true, queued: true, outcome: { ...state.outcome } };
    }

    activeLocateInFlight = true;
    state.outcome = { id: null, ref: clean, state: 'queued', zoomed: false };
    state.statusLabel = `EDA · 排队发送 ${clean}…`;
    state.lastError = null;
    pushState();

    try {
      const res = await activeClient.locate(clean);
      if (destroyed) return { ok: false, error: 'DESTROYED' };
      const outcome = res?.outcome || { id: 'pending', ref: clean, state: 'pending', zoomed: false };
      state.outcome = { ...outcome };
      state.statusLabel = outcome.state === 'pending'
        ? `EDA · 等待回执 (${clean})`
        : `EDA · ${outcome.state} (${clean})`;
      recordHistory({ type: 'locate_sent', ref: clean, id: outcome.id, state: outcome.state });
      pushState();
      return { ok: true, outcome: { ...outcome } };
    } catch (err) {
      if (destroyed) return { ok: false, error: 'DESTROYED' };
      const status = err?.status;
      if (status === 409) {
        // Could be version mismatch or offline or busy
        if (String(err.message || '').includes('版本')) {
          state.versionMismatch = true;
          state.statusLabel = 'EDA · 快照版本不匹配（已禁用定位）';
        } else {
          state.statusLabel = `EDA · 定位被拒绝 (${clean})`;
        }
      } else {
        state.statusLabel = `EDA · 定位失败 (${clean})`;
      }
      state.outcome = { id: null, ref: clean, state: 'failed', zoomed: false, error: err?.message || String(err) };
      state.lastError = err?.message || String(err);
      recordHistory({ type: 'locate_error', ref: clean, error: state.lastError });
      pushState();
      return { ok: false, error: status ? `HTTP_${status}` : 'LOCATE_FAILED', message: state.lastError };
    } finally {
      activeLocateInFlight = false;
      if (!destroyed && queuedLocateRef) {
        const nextRef = queuedLocateRef;
        queuedLocateRef = null;
        if (state.online && !state.versionMismatch && (!state.outcome || state.outcome.state !== 'pending')) {
          queueMicrotask(() => { locate(nextRef); });
        }
      }
    }
  }

  function destroy() {
    destroyed = true;
    queuedLocateRef = null;
    try { stopWatch?.(); } catch {}
    stopWatch = null;
    if (mode === 'mock' && !client && activeClient?.dispose) {
      activeClient.dispose();
    }
    activeClient = null;
    state.enabled = false;
    state.online = false;
    state.canLocate = false;
    state.statusLabel = 'EDA · 已卸载';
  }

  return {
    start,
    locate,
    setSnapshotVerified,
    getState,
    getClient: () => activeClient,
    destroy,
  };
}
