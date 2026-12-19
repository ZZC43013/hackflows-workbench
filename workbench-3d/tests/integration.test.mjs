import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  verifySnapshotMatch,
  createWorkbench3dSyncEngine,
} from '../sync-engine.js';
import {
  extractEdaScope,
  createMockEdaClient,
  createEdaAdapter,
} from '../eda-adapter.js';
import { createMockHost } from '../../Hackflows-workbench/mock-host.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const HACKFLOWS_MANIFEST = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, 'viewer-prototype', 'exports', 'hackflows', 'manifest.json'), 'utf8'),
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('snapshot verification matches real hackflows manifest and rejects mismatched project/UUID/version', () => {
  const ok = verifySnapshotMatch(HACKFLOWS_MANIFEST, {
    projectId: 'hackflows',
    projectName: 'hackflows',
    manifest: HACKFLOWS_MANIFEST,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.reason, 'matched');

  // Wrong project name (e.g. first project in /api/projects is another board)
  const wrongName = verifySnapshotMatch(HACKFLOWS_MANIFEST, {
    projectId: 'other-board',
    projectName: 'other-board',
    manifest: { ...HACKFLOWS_MANIFEST, project: { name: 'other-board', uuid: 'other-uuid' } },
  });
  assert.equal(wrongName.ok, false);
  assert.equal(wrongName.reason, 'project_name_mismatch');

  // Same project name, wrong exportedAt version
  const wrongVer = verifySnapshotMatch(HACKFLOWS_MANIFEST, {
    projectId: 'hackflows',
    projectName: 'hackflows',
    manifest: { ...HACKFLOWS_MANIFEST, exportedAt: '2026-12-19T00:00:00.000Z' },
  });
  assert.equal(wrongVer.ok, false);
  assert.equal(wrongVer.reason, 'snapshot_version_mismatch');

  // Same project name, wrong PCB UUID
  const wrongPcb = verifySnapshotMatch(HACKFLOWS_MANIFEST, {
    projectId: 'hackflows',
    projectName: 'hackflows',
    manifest: { ...HACKFLOWS_MANIFEST, pcbs: [{ ...HACKFLOWS_MANIFEST.pcbs[0], uuid: 'wrong-pcb-uuid' }] },
  });
  assert.equal(wrongPcb.ok, false);
  assert.equal(wrongPcb.reason, 'pcb_uuid_mismatch');
});

test('bidirectional sync with Hackflows-workbench mock-host: TP4 focus, reverse TP click once, U1 non-TP isolation, clear without mutating step_id', async () => {
  const host = createMockHost();
  const hostEvents = [];
  const engine = createWorkbench3dSyncEngine({ mountId: 'test-1', hostSupportsClear: false });

  // Simulate model ready + verified snapshot
  engine.setModelReady({ ok: true, reason: 'matched' });
  engine.hydrateHostContext(await host.getContext());

  const viewerCalls = [];
  const unsub = host.subscribe((ev) => {
    hostEvents.push(ev);
    const res = engine.handleHostEvent(ev);
    viewerCalls.push(...res.actions);
  });

  // 1. Host viewer.focus('TP4') -> focus.changed -> 3D selects TP4
  const focusRes = await host.invoke('viewer.focus', { ref: 'TP4' }, 'req-host-1');
  assert.equal(focusRes.ok, true);
  assert.equal(focusRes.data.step_id, 's1');
  assert.equal(viewerCalls.length, 1);
  assert.deepEqual(viewerCalls[0], { type: 'viewer.select', ref: 'TP4', focus: true, source: 'host' });

  // 3D reports selection with source='host' -> MUST NOT echo back to host
  const echoCheck = engine.handleViewerSelection({ eventId: 1, designator: 'TP4', source: 'host' });
  assert.equal(echoCheck.actions.length, 0);
  assert.equal((await host.getContext()).step_id, 's1');

  // 2. User clicks regular component U1 in 3D -> local state becomes U1, host stays TP4/s1, NO viewer.focus call
  const u1Res = engine.handleViewerSelection({ eventId: 2, designator: 'U1', source: 'canvas' });
  assert.equal(u1Res.actions.length, 0);
  assert.equal(u1Res.state.selectedDesignator, 'U1');
  assert.equal(u1Res.state.selectedIsTestPoint, false);
  assert.equal(u1Res.state.hostRef, 'TP4');
  assert.equal((await host.getContext()).step_id, 's1');
  assert.match(u1Res.state.clearNote, /普通器件 U1/);

  // 3. User clicks TP2 in 3D -> emits exactly ONE host.invoke('viewer.focus', { ref: 'TP2' })
  const tp2Res = engine.handleViewerSelection({ eventId: 3, designator: 'TP2', source: 'canvas' });
  assert.equal(tp2Res.actions.length, 1);
  assert.equal(tp2Res.actions[0].type, 'host.invoke');
  assert.equal(tp2Res.actions[0].name, 'viewer.focus');
  assert.deepEqual(tp2Res.actions[0].args, { ref: 'TP2' });

  const prevViewerCallCount = viewerCalls.length;
  const invokeRes = await host.invoke(tp2Res.actions[0].name, tp2Res.actions[0].args, tp2Res.actions[0].request_id);
  assert.equal(invokeRes.ok, true);
  assert.equal(invokeRes.data.step_id, 's2');
  // Host echoed focus.changed for our own invoke -> engine acknowledges step_id WITHOUT re-triggering 3D select
  assert.equal(viewerCalls.length, prevViewerCallCount);
  assert.equal(engine.getState().hostStepId, 's2');

  // Re-clicking same TP2 in 3D -> deduped, MUST NOT bump step_id
  const tp2Dup = engine.handleViewerSelection({ eventId: 4, designator: 'TP2', source: 'canvas' });
  assert.equal(tp2Dup.actions.length, 0);
  assert.equal(tp2Dup.dedupedHostInvoke, true);
  assert.equal((await host.getContext()).step_id, 's2');

  // 4. User clears 3D selection while host v1 lacks viewer.clear -> local cleared, host TP2/s2 untouched, explicit state
  const clearRes = engine.handleViewerSelection({ eventId: 5, designator: null, source: 'clear' });
  assert.equal(clearRes.actions.length, 0);
  assert.equal(clearRes.state.selectedDesignator, null);
  assert.equal(clearRes.state.clearState, 'local_only_host_retained');
  assert.match(clearRes.state.clearNote, /不支持清空/);
  assert.equal((await host.getContext()).step_id, 's2');
  assert.equal((await host.getContext()).latest, null, 'Must never fabricate measurements');

  unsub();
});

test('deduplication, session switch isolation, pending command during loading, and snapshot-mismatch lockout', () => {
  const engine = createWorkbench3dSyncEngine({ mountId: 'test-2' });

  // 1. Command arrives BEFORE model is ready -> buffered cleanly
  const early = engine.handleHostEvent({
    session_id: 'sess-1',
    seq: 1,
    type: 'focus.changed',
    data: { ref: 'TP4', step_id: 's1' },
  });
  assert.equal(early.actions.length, 0);
  assert.equal(early.state.pendingViewerCommand.ref, 'TP4');

  // Duplicate seq in same session -> ignored
  const dup = engine.handleHostEvent({
    session_id: 'sess-1',
    seq: 1,
    type: 'focus.changed',
    data: { ref: 'TP4', step_id: 's1' },
  });
  assert.equal(dup.ignored, true);
  assert.equal(dup.reason, 'duplicate_seq');
  assert.equal(dup.state.dedupedHostEvents, 1);

  // Model becomes ready & verified -> replays buffered TP4 focus
  const readyRes = engine.setModelReady({ ok: true, reason: 'matched' });
  assert.equal(readyRes.actions.length, 1);
  assert.equal(readyRes.actions[0].ref, 'TP4');

  // 2. Session switch (sess-1 -> sess-2) clears old state and ignores stale sess-1 events
  const switched = engine.handleHostEvent({
    session_id: 'sess-2',
    seq: 1,
    type: 'focus.changed',
    data: { ref: 'TP1', step_id: 's1' },
  });
  assert.equal(switched.state.sessionId, 'sess-2');
  assert.ok(switched.actions.some((a) => a.type === 'viewer.clear' && a.source === 'session-switch'));
  assert.ok(switched.actions.some((a) => a.type === 'viewer.select' && a.ref === 'TP1'));

  const staleOld = engine.handleHostEvent({
    session_id: 'sess-1',
    seq: 99,
    type: 'focus.changed',
    data: { ref: 'TP4', step_id: 's9' },
  });
  assert.equal(staleOld.ignored, true);
  assert.equal(staleOld.reason, 'expired_session');
  assert.equal(staleOld.state.staleSessionEvents, 1);

  // 3. Snapshot mismatch disables host write-back and imperative focus
  const badEngine = createWorkbench3dSyncEngine({ mountId: 'test-mismatch' });
  badEngine.setModelReady({ ok: false, reason: 'project_name_mismatch', message: '不匹配' });
  const blockedFocus = badEngine.requestFocus('TP4');
  assert.equal(blockedFocus.blockedBySnapshot, true);
  assert.equal(blockedFocus.actions.length, 0);
  const blockedWrite = badEngine.handleViewerSelection({ eventId: 1, designator: 'TP4', source: 'canvas' });
  assert.equal(blockedWrite.blockedBySnapshot, true);
  assert.equal(blockedWrite.actions.length, 0);

  // 4. Destroy stops all further actions
  engine.destroy();
  const afterDestroy = engine.handleHostEvent({
    session_id: 'sess-2',
    seq: 2,
    type: 'focus.changed',
    data: { ref: 'TP3', step_id: 's2' },
  });
  assert.equal(afterDestroy.ignored, true);
  assert.equal(afterDestroy.actions.length, 0);
});

test('EDA adapter (mock double): inbound U1 select without auto-locate, outbound locate lifecycle (pending -> selected / failed / timeout / offline / mismatch), destroy cleanup', async () => {
  // Scope validation rejects multi-PCB manifests
  const multiPcb = extractEdaScope({ ...HACKFLOWS_MANIFEST, pcbs: [{ uuid: 'a' }, { uuid: 'b' }] });
  assert.equal(multiPcb.ok, false);
  assert.equal(multiPcb.reason, 'not_single_pcb');

  const inboundCalls = [];
  const stateHistory = [];
  const mockClient = createMockEdaClient(HACKFLOWS_MANIFEST, {
    knownRefs: ['U1', 'TP4', 'R4', 'C7', 'F2'],
    autoResolveMs: 40,
    defaultOutcomeMode: 'selected',
  });

  let locateCallsCount = 0;
  const origLocate = mockClient.locate.bind(mockClient);
  mockClient.locate = async (ref) => {
    locateCallsCount += 1;
    return origLocate(ref);
  };

  const adapter = createEdaAdapter({
    mode: 'mock',
    manifest: HACKFLOWS_MANIFEST,
    client: mockClient,
    onInboundSelect: (ref) => inboundCalls.push(ref),
    onStateChange: (st) => stateHistory.push(st),
  });

  adapter.start();
  await sleep(20);
  assert.equal(adapter.getState().online, true);
  assert.equal(adapter.getState().canLocate, true);

  // 1. Simulated EDA selects U1 -> notifies 3D inbound callback, MUST NOT call locate() back
  mockClient.simulateEdaSelect('U1');
  assert.deepEqual(inboundCalls, ['U1']);
  assert.equal(locateCallsCount, 0);

  // 2. Explicit user locate('TP4') -> pending first -> selected + zoomed
  const locOk = await adapter.locate('TP4');
  assert.equal(locOk.ok, true);
  assert.equal(locOk.outcome.state, 'pending');
  assert.equal(locateCallsCount, 1);
  await sleep(70);
  assert.equal(adapter.getState().outcome.state, 'selected');
  assert.equal(adapter.getState().outcome.zoomed, true);

  // 3. Simulated failure outcome
  mockClient.setNextOutcomeMode('failed');
  await adapter.locate('R4');
  await sleep(70);
  assert.equal(adapter.getState().outcome.state, 'failed');

  // 4. Simulated timeout (expired) outcome
  mockClient.setNextOutcomeMode('timeout');
  await adapter.locate('C7');
  await sleep(70);
  assert.equal(adapter.getState().outcome.state, 'timeout');

  // 5. Offline disables locate cleanly without crashing
  mockClient.setOnline(false);
  assert.equal(adapter.getState().online, false);
  assert.equal(adapter.getState().canLocate, false);
  const locOffline = await adapter.locate('TP4');
  assert.equal(locOffline.ok, false);
  assert.equal(locOffline.error, 'OFFLINE');

  // 6. Version mismatch disables locate cleanly
  mockClient.setOnline(true);
  mockClient.setVersionMismatch(true);
  assert.equal(adapter.getState().versionMismatch, true);
  assert.equal(adapter.getState().canLocate, false);
  const locMismatch = await adapter.locate('TP4');
  assert.equal(locMismatch.ok, false);
  assert.equal(locMismatch.error, 'VERSION_MISMATCH');

  // 7. destroy() unsubscribes watcher cleanly
  assert.equal(mockClient.getWatcherCount(), 1);
  adapter.destroy();
  assert.equal(mockClient.getWatcherCount(), 0);
  mockClient.dispose();
});

test('EDA adapter supports optional real createEdaClient injection and default off mode', async () => {
  // Default 'off' makes zero calls
  const offAdapter = createEdaAdapter({ mode: 'off', manifest: HACKFLOWS_MANIFEST });
  offAdapter.start();
  assert.equal(offAdapter.getState().enabled, false);
  assert.equal((await offAdapter.locate('TP4')).error, 'DISABLED');

  // Optional injected factory (stubbed, never touches real port 18456)
  let factoryCalledWith = null;
  let stopped = false;
  const injected = createEdaAdapter({
    mode: 'injected',
    manifest: HACKFLOWS_MANIFEST,
    baseUrl: '/api/eda',
    createEdaClient: (m, base) => {
      factoryCalledWith = { version: m.exportedAt, base };
      return {
        status: async () => ({ apiVersion: 1, online: true, event: null, outcome: null }),
        locate: async (ref) => ({ apiVersion: 1, online: true, outcome: { id: 'inj-1', ref, state: 'pending' } }),
        watch: (onStatus) => {
          onStatus({ apiVersion: 1, online: true, event: null, outcome: null }, null);
          return () => { stopped = true; };
        },
      };
    },
  });

  injected.start();
  assert.deepEqual(factoryCalledWith, { version: HACKFLOWS_MANIFEST.exportedAt, base: '/api/eda' });
  assert.equal(injected.getState().online, true);
  const res = await injected.locate('TP4');
  assert.equal(res.ok, true);
  assert.equal(res.outcome.id, 'inj-1');
  injected.destroy();
  assert.equal(stopped, true);
});
