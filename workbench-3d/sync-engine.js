// Pure browser- and Node-compatible shared state & contract sync engine for mounting the 3D viewer into Hackflows Workbench.
// Zero DOM dependencies so all contract edge cases are unit-testable under `node --test`.

export const DEFAULT_TEST_POINT_RE = /^TP([1-9]|1[0-5])$/;

/**
 * Verify that the loaded 3D bundle snapshot matches the expected workbench manifest / board identity.
 * Never assumes the first exported project in /api/projects is the correct project.
 */
export function verifySnapshotMatch(expectedManifest, loadedSnapshot) {
  if (!loadedSnapshot || (!loadedSnapshot.projectId && !loadedSnapshot.projectName && !loadedSnapshot.manifest)) {
    return {
      ok: false,
      reason: 'missing_loaded_snapshot',
      message: '3D 查看器尚未报告已加载快照信息，禁止启用联动。',
    };
  }

  const loadedManifest = loadedSnapshot.manifest || null;
  const loadedName = String(loadedManifest?.project?.name || loadedSnapshot.projectName || loadedSnapshot.projectId || '').trim();
  const loadedProjectUuid = String(loadedManifest?.project?.uuid || loadedSnapshot.projectUuid || '').trim();
  const loadedPcbUuid = String(loadedManifest?.pcbs?.[0]?.uuid || loadedSnapshot.pcbUuid || '').trim();
  const loadedVersion = String(loadedManifest?.exportedAt || loadedSnapshot.version || '').trim();

  if (!expectedManifest) {
    // No explicit manifest given: still verify we have a valid non-empty project name
    if (!loadedName) {
      return {
        ok: false,
        reason: 'unknown_loaded_project',
        message: '已加载 3D 快照缺少工程标识，禁止联动。',
      };
    }
    return {
      ok: true,
      reason: 'no_expected_manifest_unchecked',
      message: `已加载快照 ${loadedName}（未提供预期 manifest 仅作基础标识核验）。`,
      scope: {
        projectName: loadedName,
        projectUuid: loadedProjectUuid || null,
        pcbUuid: loadedPcbUuid || null,
        version: loadedVersion || null,
      },
    };
  }

  const expName = String(expectedManifest.project?.name || expectedManifest.projectName || '').trim();
  const expProjectUuid = String(expectedManifest.project?.uuid || expectedManifest.projectUuid || '').trim();
  const expPcbUuid = String(expectedManifest.pcbs?.[0]?.uuid || expectedManifest.pcbUuid || '').trim();
  const expVersion = String(expectedManifest.exportedAt || expectedManifest.version || '').trim();
  const expBoardId = String(expectedManifest.board_id || expectedManifest.boardId || '').trim();

  // Check project name match (or board_id prefix match like hackflows-v0.6 -> hackflows)
  const expectedBase = expName || expBoardId.replace(/[-_]?v\d+(?:\.\d+)*$/i, '').trim();
  if (expectedBase && loadedName && expectedBase.toLowerCase() !== loadedName.toLowerCase()) {
    return {
      ok: false,
      reason: 'project_name_mismatch',
      message: `快照工程不匹配：主工作台期望 "${expectedBase}"，但 3D 查看器加载了 "${loadedName}"，已禁用双向联动。`,
      expected: { projectName: expectedBase, projectUuid: expProjectUuid, pcbUuid: expPcbUuid, version: expVersion },
      actual: { projectName: loadedName, projectUuid: loadedProjectUuid, pcbUuid: loadedPcbUuid, version: loadedVersion },
    };
  }

  if (expProjectUuid && loadedProjectUuid && expProjectUuid !== loadedProjectUuid) {
    return {
      ok: false,
      reason: 'project_uuid_mismatch',
      message: `快照工程 UUID 不匹配，已禁用双向联动与 EDA 定位。`,
      expected: { projectUuid: expProjectUuid },
      actual: { projectUuid: loadedProjectUuid },
    };
  }

  if (expPcbUuid && loadedPcbUuid && expPcbUuid !== loadedPcbUuid) {
    return {
      ok: false,
      reason: 'pcb_uuid_mismatch',
      message: `快照 PCB UUID 不匹配，已禁用双向联动与 EDA 定位。`,
      expected: { pcbUuid: expPcbUuid },
      actual: { pcbUuid: loadedPcbUuid },
    };
  }

  if (expVersion && loadedVersion && expVersion !== loadedVersion) {
    return {
      ok: false,
      reason: 'snapshot_version_mismatch',
      message: `快照导出时间版本不匹配（期望 ${expVersion}，实际 ${loadedVersion}），已禁用双向联动与 EDA 定位。`,
      expected: { version: expVersion },
      actual: { version: loadedVersion },
    };
  }

  return {
    ok: true,
    reason: 'matched',
    message: `快照核验一致：${loadedName}${loadedVersion ? ` (${loadedVersion})` : ''}`,
    scope: {
      projectName: loadedName,
      projectUuid: loadedProjectUuid || expProjectUuid || null,
      pcbUuid: loadedPcbUuid || expPcbUuid || null,
      version: loadedVersion || expVersion || null,
    },
  };
}

/**
 * Pure bidirectional synchronization engine between the main workbench host (`getContext/subscribe/invoke`)
 * and the embedded 3D viewer (`selectComponent/clearSelection/toggleNet/getState`).
 *
 * Guarantees:
 * - Dedupes host events by (session_id, seq) and isolates expired sessions on session switch.
 * - Buffers commands while 3D model is still loading and replays latest upon ready.
 * - Never sends regular components (e.g. U1) to `viewer.focus`; never mutates `step_id` or fabricates measurements.
 * - Handles host lacking `viewer.clear` explicitly without infinite echo loops.
 */
export function createWorkbench3dSyncEngine({
  mountId = 'hf3d-1',
  isTestPointRef = (ref) => DEFAULT_TEST_POINT_RE.test(String(ref || '').trim()),
  hostSupportsClear = false,
} = {}) {
  let reqCounter = 0;
  const expiredSessions = new Set();

  const state = {
    mounted: true,
    destroyed: false,
    modelReady: false,
    snapshotVerified: false,
    snapshotReason: 'pending_model_load',
    snapshotMessage: '等待 3D 模型加载并核验快照…',
    // Session & host state (read-only mirror of host contract)
    sessionId: null,
    boardId: null,
    lastSeq: 0,
    hostRef: null,
    hostStepId: null,
    hostLatest: null,
    hostClearSupported: Boolean(hostSupportsClear),
    // Local 3D viewer state (independent of host TP step when viewing non-TP parts like U1)
    selectedDesignator: null,
    selectedPad: null,
    activeNet: null,
    selectedIsTestPoint: false,
    // Synchronization status
    clearState: 'idle', // 'idle' | 'synced' | 'local_only_host_retained'
    clearNote: '',
    pendingViewerCommand: null, // Buffered while !modelReady
    pendingHostInvokeRef: null, // Guards against echo when host emits focus.changed for our own invoke
    lastViewerEventSeq: 0,
    dedupedHostEvents: 0,
    staleSessionEvents: 0,
  };

  function makeRequestId(op, ref = '') {
    reqCounter += 1;
    return `${mountId}:${state.sessionId || 'nosess'}:${op}:${ref || 'none'}:${reqCounter}`;
  }

  function snapshotState() {
    return {
      ...state,
      hostLatest: state.hostLatest ? { ...state.hostLatest } : null,
      pendingViewerCommand: state.pendingViewerCommand ? { ...state.pendingViewerCommand } : null,
    };
  }

  function hydrateHostContext(ctx = {}) {
    if (state.destroyed) return { actions: [], state: snapshotState() };
    const actions = [];
    const prevSession = state.sessionId;
    if (ctx.session_id && prevSession && ctx.session_id !== prevSession) {
      expiredSessions.add(prevSession);
      state.lastSeq = 0;
      state.pendingHostInvokeRef = null;
      actions.push({ type: 'viewer.clear', source: 'session-switch' });
    }
    state.sessionId = ctx.session_id ?? state.sessionId;
    state.boardId = ctx.board_id ?? state.boardId;
    state.hostRef = ctx.ref ?? null;
    state.hostStepId = ctx.step_id ?? null;
    state.hostLatest = ctx.latest ? { ...ctx.latest } : null;

    if (state.hostRef) {
      if (state.modelReady && state.snapshotVerified) {
        actions.push({ type: 'viewer.select', ref: state.hostRef, focus: true, source: 'host' });
      } else {
        state.pendingViewerCommand = { type: 'viewer.select', ref: state.hostRef, focus: true, source: 'host' };
      }
    }
    return { actions, state: snapshotState() };
  }

  function setModelReady(verificationResult) {
    if (state.destroyed) return { actions: [], state: snapshotState() };
    state.modelReady = true;
    state.snapshotVerified = Boolean(verificationResult?.ok);
    state.snapshotReason = verificationResult?.reason || (state.snapshotVerified ? 'matched' : 'mismatch');
    state.snapshotMessage = verificationResult?.message || '';

    const actions = [];
    const queued = state.pendingViewerCommand;
    state.pendingViewerCommand = null;

    if (state.snapshotVerified && queued) {
      actions.push(queued);
    }
    return { actions, state: snapshotState() };
  }

  function handleHostEvent(ev) {
    if (state.destroyed || !ev || typeof ev !== 'object') {
      return { ignored: true, reason: 'destroyed_or_invalid', actions: [], state: snapshotState() };
    }

    const evSession = ev.session_id ?? null;
    const evSeq = Number(ev.seq || 0);

    // Reject events from previously ended/superseded sessions
    if (evSession && expiredSessions.has(evSession)) {
      state.staleSessionEvents += 1;
      return { ignored: true, reason: 'expired_session', actions: [], state: snapshotState() };
    }

    const actions = [];

    // Session switch detected
    if (evSession && state.sessionId && evSession !== state.sessionId) {
      expiredSessions.add(state.sessionId);
      state.sessionId = evSession;
      state.lastSeq = 0;
      state.hostRef = null;
      state.hostStepId = null;
      state.hostLatest = null;
      state.selectedDesignator = null;
      state.selectedPad = null;
      state.activeNet = null;
      state.selectedIsTestPoint = false;
      state.pendingHostInvokeRef = null;
      state.pendingViewerCommand = null;
      state.clearState = 'idle';
      state.clearNote = '';
      if (state.modelReady) {
        actions.push({ type: 'viewer.clear', source: 'session-switch' });
      }
    } else if (evSession && !state.sessionId) {
      state.sessionId = evSession;
    }

    // Deduplicate same (session_id, seq)
    if (evSeq > 0 && evSeq <= state.lastSeq) {
      state.dedupedHostEvents += 1;
      return { ignored: true, reason: 'duplicate_seq', actions: [], state: snapshotState() };
    }
    if (evSeq > 0) state.lastSeq = evSeq;
    if (ev.board_id) state.boardId = ev.board_id;

    if (ev.type === 'session.ended' || ev.type === 'session.reset') {
      if (state.sessionId) expiredSessions.add(state.sessionId);
      state.hostRef = null;
      state.hostStepId = null;
      state.hostLatest = null;
      state.pendingHostInvokeRef = null;
      state.pendingViewerCommand = null;
      state.selectedDesignator = null;
      state.selectedPad = null;
      state.activeNet = null;
      state.selectedIsTestPoint = false;
      if (state.modelReady) actions.push({ type: 'viewer.clear', source: 'session-ended' });
      return { ignored: false, actions, state: snapshotState() };
    }

    if (ev.type === 'focus.changed') {
      const nextRef = ev.data?.ref || null;
      const nextStep = ev.data?.step_id || null;
      state.hostRef = nextRef;
      state.hostStepId = nextStep;
      state.clearState = 'synced';
      state.clearNote = '';

      // If this event is the echo of our own 3D -> host `viewer.focus` call, acknowledge step_id without re-selecting 3D
      if (state.pendingHostInvokeRef && nextRef && state.pendingHostInvokeRef.toUpperCase() === String(nextRef).toUpperCase()) {
        state.pendingHostInvokeRef = null;
        return { ignored: false, echoAcknowledged: true, actions, state: snapshotState() };
      }

      if (!nextRef) {
        if (state.modelReady && state.snapshotVerified) {
          actions.push({ type: 'viewer.clear', source: 'host' });
        } else {
          state.pendingViewerCommand = { type: 'viewer.clear', source: 'host' };
        }
        return { ignored: false, actions, state: snapshotState() };
      }

      const cmd = { type: 'viewer.select', ref: nextRef, focus: true, source: 'host' };
      if (!state.modelReady) {
        state.pendingViewerCommand = cmd;
      } else if (state.snapshotVerified) {
        actions.push(cmd);
      }
      return { ignored: false, actions, state: snapshotState() };
    }

    if (ev.type === 'focus.cleared') {
      state.hostRef = null;
      state.hostStepId = null;
      state.clearState = 'synced';
      state.clearNote = '';
      if (state.modelReady && state.snapshotVerified) {
        actions.push({ type: 'viewer.clear', source: 'host' });
      } else {
        state.pendingViewerCommand = { type: 'viewer.clear', source: 'host' };
      }
      return { ignored: false, actions, state: snapshotState() };
    }

    if (ev.type === 'meter.reading' && ev.data) {
      state.hostLatest = { ...ev.data };
    }

    return { ignored: false, actions, state: snapshotState() };
  }

  /**
   * Handle selection events emitted by the embedded 3D viewer (`hackflows:selection-change`).
   * Decides whether to invoke `host.invoke('viewer.focus', ...)` (ONLY for genuine user selection of a TP when snapshot is verified).
   */
  function handleViewerSelection(detail = {}) {
    if (state.destroyed) return { actions: [], state: snapshotState() };

    const seq = Number(detail.eventId || 0);
    if (seq > 0 && seq <= state.lastViewerEventSeq) {
      return { ignored: true, reason: 'duplicate_viewer_event', actions: [], state: snapshotState() };
    }
    if (seq > 0) state.lastViewerEventSeq = seq;

    const src = String(detail.source || 'inspector');
    const des = detail.designator ? String(detail.designator).trim() : null;
    const isTp = Boolean(des && isTestPointRef(des));

    state.selectedDesignator = des;
    state.selectedPad = detail.selectedPad || null;
    state.activeNet = detail.activeNet || null;
    state.selectedIsTestPoint = isTp;

    const actions = [];

    // Snapshot mismatch blocks all host write-backs (3D stays independently usable!)
    if (!state.snapshotVerified) {
      return { actions, blockedBySnapshot: true, state: snapshotState() };
    }

    // Selections originating from host / session-switch / project-reset / eda MUST NOT loop back to host!
    // Note: EDA selecting a regular component U1 updates 3D only; EDA selecting TP4 updates 3D without auto-writing host unless explicitly enabled.
    if (src === 'host' || src === 'session-switch' || src === 'session-ended' || src === 'project-reset') {
      return { actions, state: snapshotState() };
    }

    // Case A: User cleared 3D selection
    if (!des) {
      if (state.hostRef) {
        if (state.hostClearSupported) {
          actions.push({
            type: 'host.invoke',
            name: 'viewer.clear',
            args: {},
            request_id: makeRequestId('clear'),
          });
          state.clearState = 'synced';
          state.clearNote = '已请求宿主清空当前测点焦点。';
        } else {
          state.clearState = 'local_only_host_retained';
          state.clearNote = `已清空 3D 选中；当前宿主协议不支持清空测点步骤，宿主仍保留 ${state.hostRef}（${state.hostStepId || '无步骤'}），未修改 step_id。`;
        }
      } else {
        state.clearState = 'synced';
        state.clearNote = '';
      }
      return { actions, state: snapshotState() };
    }

    // Case B: User selected a regular component (e.g. U1, R4, C7, F2) — NOT a test point!
    // Update local component state ONLY; do NOT invoke viewer.focus and do NOT treat old TP4 as current 3D target.
    if (!isTp) {
      state.clearState = 'idle';
      state.clearNote = state.hostRef
        ? `当前 3D 查看普通器件 ${des}（非测点）；宿主测量步骤仍为 ${state.hostRef}（${state.hostStepId || '—'}），未变更。`
        : '';
      return { actions, state: snapshotState() };
    }

    // Case C: User clicked/jumped to a valid test point (e.g. TP4) in 3D (canvas / search / net-jump / inspector)
    if (src === 'eda') {
      // EDA inbound selection focuses 3D without automatically mutating host measurement steps
      return { actions, state: snapshotState() };
    }

    // Dedupe: if host already points to this exact TP, do NOT invoke viewer.focus again (prevents extra step_id bump & loops)
    if (state.hostRef && state.hostRef.toUpperCase() === des.toUpperCase()) {
      state.clearState = 'synced';
      state.clearNote = '';
      return { actions, dedupedHostInvoke: true, state: snapshotState() };
    }

    state.pendingHostInvokeRef = des;
    state.clearState = 'synced';
    state.clearNote = '';
    actions.push({
      type: 'host.invoke',
      name: 'viewer.focus',
      args: { ref: des },
      request_id: makeRequestId('focus', des),
    });
    return { actions, state: snapshotState() };
  }

  /**
   * Handle imperative `instance.focus(ref, opts)` call from host / caller.
   */
  function requestFocus(ref, { focus = true, source = 'host' } = {}) {
    if (state.destroyed) return { actions: [], state: snapshotState() };
    const clean = String(ref || '').trim();
    if (!clean) return requestClear({ source });

    const cmd = { type: 'viewer.select', ref: clean, focus: Boolean(focus), source };
    if (!state.modelReady) {
      state.pendingViewerCommand = cmd;
      return { queued: true, actions: [], state: snapshotState() };
    }
    if (!state.snapshotVerified) {
      return { blockedBySnapshot: true, actions: [], state: snapshotState() };
    }
    return { queued: false, actions: [cmd], state: snapshotState() };
  }

  function requestClear({ source = 'clear' } = {}) {
    if (state.destroyed) return { actions: [], state: snapshotState() };
    state.pendingViewerCommand = null;
    if (!state.modelReady) {
      state.selectedDesignator = null;
      state.selectedPad = null;
      state.activeNet = null;
      state.selectedIsTestPoint = false;
      return { actions: [], state: snapshotState() };
    }
    return { actions: [{ type: 'viewer.clear', source }], state: snapshotState() };
  }

  function destroy() {
    state.destroyed = true;
    state.mounted = false;
    state.pendingViewerCommand = null;
    state.pendingHostInvokeRef = null;
    return snapshotState();
  }

  return {
    getState: snapshotState,
    hydrateHostContext,
    setModelReady,
    handleHostEvent,
    handleViewerSelection,
    requestFocus,
    requestClear,
    destroy,
  };
}
