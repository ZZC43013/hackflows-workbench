import * as THREE from 'three';
import { createTestProbe } from './probe-mesh.js';
import { evaluateProbePhase } from './tutorial-steps.js';

/**
 * Reusable 3D dual-state test probe overlay controller.
 * Manages:
 * - Solid red/black probes for actual current position (or tutorial step)
 * - Translucent cyan/blue ghost probes for AI target guide
 * - Curved dashed flight trajectory arc from current -> target
 * - Surface raycasting for test points (TP1..TP15), components (U5, SW1...), and pins (U5.5, SW1.1...)
 */
export function createProbeController({ scene, testPoints = [], components = [] }) {
  const redProbe = createTestProbe({ role: 'red', color: 0xdc2626, glowColor: 0xff5a5f });
  const blackProbe = createTestProbe({ role: 'black', color: 0x334155, glowColor: 0x94a3b8 });
  const targetRedProbe = createTestProbe({ role: 'red', color: 0x14b8a6, glowColor: 0x53e3c4, ghost: true });
  const targetBlackProbe = createTestProbe({ role: 'black', color: 0x0284c7, glowColor: 0x38bdf8, ghost: true });

  for (const p of [redProbe, blackProbe, targetRedProbe, targetBlackProbe]) {
    p.root.visible = false;
    p.markerGroup.visible = false;
    scene.add(p.root, p.markerGroup);
  }

  const guideArcMat = new THREE.LineDashedMaterial({
    color: 0x53e3c4,
    dashSize: 1.8,
    gapSize: 1.1,
    transparent: true,
    opacity: 0.92,
  });
  const guideArcLine = new THREE.Line(new THREE.BufferGeometry(), guideArcMat);
  guideArcLine.visible = false;
  scene.add(guideArcLine);

  const raycaster = new THREE.Raycaster();
  const downDir = new THREE.Vector3(0, -1, 0);

  // Build local lookup catalog for TP / component / pin coordinates
  const tpMap = new Map(testPoints.map((tp) => [String(tp.id).toUpperCase(), { ...tp, kind: 'tp', label: tp.net ? `${tp.id} (${tp.net})` : tp.id }]));
  const compMap = new Map();
  const pinMap = new Map();
  for (const c of components) {
    const ref = String(c.ref).toUpperCase();
    compMap.set(ref, c);
    for (const p of c.pins || []) {
      pinMap.set(String(p.id).toUpperCase(), p);
    }
  }

  const worldPosCache = new Map();
  let modelGroup = null;
  let modelTopY = 4.6;
  let animProgress = 1;
  let animDuration = 1.35;
  let lastPhase = 'idle';

  const redStart = new THREE.Vector3();
  const redEnd = new THREE.Vector3();
  const blackStart = new THREE.Vector3();
  const blackEnd = new THREE.Vector3();
  const redCurrent = new THREE.Vector3();
  const blackCurrent = new THREE.Vector3();
  let redYawStart = 0;
  let redYawEnd = 0;
  let blackYawStart = 0;
  let blackYawEnd = 0;
  let redScaleStart = 1;
  let redScaleEnd = 1;
  let blackScaleStart = 1;
  let blackScaleEnd = 1;
  let hasPlacedProbes = false;
  const targetRedPos = new THREE.Vector3();
  const targetBlackPos = new THREE.Vector3();

  function shortestAngleLerp(a, b, t) {
    const diff = Math.atan2(Math.sin(b - a), Math.cos(b - a));
    return a + diff * t;
  }

  let showTargetRedGhost = false;
  let showTargetBlackGhost = false;
  let showCable = true;

  function resolveMeta(spec) {
    if (!spec) return null;
    const norm = String(spec).trim().toUpperCase().replace(':', '.');
    if (tpMap.has(norm)) return tpMap.get(norm);
    if (pinMap.has(norm)) return pinMap.get(norm);
    if (compMap.has(norm)) {
      const c = compMap.get(norm);
      if (c.defaultPinId && pinMap.has(c.defaultPinId)) return pinMap.get(c.defaultPinId);
      return {
        id: c.ref,
        kind: 'component',
        ref: c.ref,
        pin: null,
        net: c.nets?.[0] || '',
        x_mm: c.x_mm,
        y_mm: c.y_mm,
        label: c.ref,
      };
    }
    return null;
  }

  function resolveWorldPos(spec) {
    const meta = resolveMeta(spec);
    if (!meta || !modelGroup) return null;
    if (worldPosCache.has(meta.id)) return worldPosCache.get(meta.id).clone();

    const localTop = new THREE.Vector3(meta.x_mm, meta.y_mm, 24);
    const worldTop = localTop.applyMatrix4(modelGroup.matrixWorld);
    raycaster.set(worldTop, downDir);
    const hits = raycaster.intersectObject(modelGroup, true);
    let result;
    if (hits.length > 0) {
      const best = hits.find((h) => h.point.y >= modelTopY - 2.5) || hits[0];
      result = best.point.clone();
    } else {
      result = new THREE.Vector3(worldTop.x, modelTopY, worldTop.z);
    }
    worldPosCache.set(meta.id, result);
    return result.clone();
  }

  function attachModel(group, topY = 4.6) {
    modelGroup = group;
    modelTopY = topY;
    worldPosCache.clear();
  }

  function updateGuideArc(fromPos, toPos, visible) {
    if (!visible || !fromPos || !toPos) {
      guideArcLine.visible = false;
      return;
    }
    const mid = fromPos.clone().add(toPos).multiplyScalar(0.5);
    const dist = fromPos.distanceTo(toPos);
    mid.y += Math.max(8, Math.min(22, dist * 0.42));
    const curve = new THREE.QuadraticBezierCurve3(
      fromPos.clone().add(new THREE.Vector3(0, 0.5, 0)),
      mid,
      toPos.clone().add(new THREE.Vector3(0, 0.5, 0)),
    );
    guideArcLine.geometry.dispose();
    guideArcLine.geometry = new THREE.BufferGeometry().setFromPoints(curve.getPoints(36));
    guideArcLine.computeLineDistances();
    guideArcLine.visible = true;
  }

  function setTargetGhostVisible(redVis, blackVis) {
    showTargetRedGhost = Boolean(redVis);
    showTargetBlackGhost = Boolean(blackVis);
    targetRedProbe.root.visible = showTargetRedGhost;
    targetRedProbe.markerGroup.visible = showTargetRedGhost;
    targetBlackProbe.root.visible = showTargetBlackGhost;
    targetBlackProbe.markerGroup.visible = showTargetBlackGhost;
  }

  function showPair({ redId, gndId, fromCurrent = true }) {
    const rEnd = resolveWorldPos(redId);
    const bEnd = resolveWorldPos(gndId);
    setTargetGhostVisible(false, false);
    updateGuideArc(null, null, false);
    if (!rEnd || !bEnd) return [];

    // Point the handles away from each other while keeping both tips fixed.
    const yaw = Math.atan2(bEnd.z - rEnd.z, rEnd.x - bEnd.x);
    const nextRedYaw = yaw - 0.64;
    const nextBlackYaw = yaw + 0.55;
    const nextRedScale = String(redId).includes('.') ? 0.26 : 1;
    const nextBlackScale = String(gndId).includes('.') ? 0.26 : 1;
    const keepCurrent = fromCurrent && hasPlacedProbes;

    redEnd.copy(rEnd);
    blackEnd.copy(bEnd);
    redYawEnd = nextRedYaw;
    blackYawEnd = nextBlackYaw;
    redScaleEnd = nextRedScale;
    blackScaleEnd = nextBlackScale;

    if (keepCurrent) {
      redStart.copy(redCurrent);
      blackStart.copy(blackCurrent);
      redYawStart = redProbe.root.rotation.y;
      blackYawStart = blackProbe.root.rotation.y;
      redScaleStart = redProbe.markerGroup.scale.x;
      blackScaleStart = blackProbe.markerGroup.scale.x;
      // If both tips and orientations are already at target, avoid redundant replay.
      if (redStart.distanceTo(redEnd) < 0.05 && blackStart.distanceTo(blackEnd) < 0.05) {
        redProbe.root.visible = true;
        blackProbe.root.visible = true;
        redProbe.markerGroup.visible = true;
        blackProbe.markerGroup.visible = true;
        redProbe.root.rotation.y = redYawEnd;
        blackProbe.root.rotation.y = blackYawEnd;
        redProbe.markerGroup.scale.setScalar(redScaleEnd);
        blackProbe.markerGroup.scale.setScalar(blackScaleEnd);
        animProgress = 1;
        return [rEnd, bEnd];
      }
    } else {
      redStart.copy(rEnd).add(new THREE.Vector3(10, 0, 12));
      blackStart.copy(bEnd).add(new THREE.Vector3(-10, 0, 12));
      redCurrent.copy(redStart);
      blackCurrent.copy(blackStart);
      redYawStart = nextRedYaw;
      blackYawStart = nextBlackYaw;
      redScaleStart = nextRedScale;
      blackScaleStart = nextBlackScale;
      redProbe.root.rotation.y = nextRedYaw;
      blackProbe.root.rotation.y = nextBlackYaw;
      redProbe.markerGroup.scale.setScalar(nextRedScale);
      blackProbe.markerGroup.scale.setScalar(nextBlackScale);
      hasPlacedProbes = true;
    }
    redProbe.root.visible = true;
    blackProbe.root.visible = true;
    redProbe.markerGroup.visible = true;
    blackProbe.markerGroup.visible = true;
    animProgress = 0;
    return [rEnd, bEnd];
  }

  function showLiveState(ls) {
    const curRed = ls.current?.redId ? resolveWorldPos(ls.current.redId) : null;
    const curGnd = ls.current?.gndId ? resolveWorldPos(ls.current.gndId) : null;
    const tgtRed = ls.target?.redId ? resolveWorldPos(ls.target.redId) : null;
    const tgtGnd = ls.target?.gndId ? resolveWorldPos(ls.target.gndId) : null;

    if (curRed && curGnd) {
      redEnd.copy(curRed);
      blackEnd.copy(curGnd);
      if (redProbe.root.visible) {
        redStart.copy(redCurrent);
        blackStart.copy(blackCurrent);
      } else {
        redStart.copy(curRed).add(new THREE.Vector3(8, 0, 10));
        blackStart.copy(curGnd).add(new THREE.Vector3(-8, 0, 10));
      }
      redProbe.root.visible = true;
      blackProbe.root.visible = true;
      redProbe.markerGroup.visible = true;
      blackProbe.markerGroup.visible = true;
      animProgress = 0;
    } else {
      redProbe.root.visible = false;
      blackProbe.root.visible = false;
      redProbe.markerGroup.visible = false;
      blackProbe.markerGroup.visible = false;
    }

    const redDiff = Boolean(tgtRed && (!curRed || ls.current.redId !== ls.target.redId));
    const gndDiff = Boolean(tgtGnd && (!curGnd || ls.current.gndId !== ls.target.gndId));
    if (tgtRed) targetRedPos.copy(tgtRed);
    if (tgtGnd) targetBlackPos.copy(tgtGnd);
    setTargetGhostVisible(redDiff, gndDiff);
    updateGuideArc(curRed, tgtRed, Boolean(curRed && tgtRed && ls.current.redId !== ls.target.redId));

    return [curRed, curGnd, tgtRed, tgtGnd].filter(Boolean);
  }

  function update({ dt, timeSec, speed = 1 }) {
    if (animProgress < 1) {
      animProgress = Math.min(1, animProgress + (dt * speed) / animDuration);
    }
    const pState = evaluateProbePhase(animProgress);
    lastPhase = pState.phase;

    if (redProbe.root.visible && blackProbe.root.visible) {
      redCurrent.lerpVectors(redStart, redEnd, pState.moveT);
      blackCurrent.lerpVectors(blackStart, blackEnd, pState.moveT);
      redProbe.root.rotation.y = shortestAngleLerp(redYawStart, redYawEnd, pState.moveT);
      blackProbe.root.rotation.y = shortestAngleLerp(blackYawStart, blackYawEnd, pState.moveT);
      redProbe.markerGroup.scale.setScalar(redScaleStart + (redScaleEnd - redScaleStart) * pState.moveT);
      blackProbe.markerGroup.scale.setScalar(blackScaleStart + (blackScaleEnd - blackScaleStart) * pState.moveT);
      const redMoved = redStart.distanceTo(redEnd) > 0.5;
      const blackMoved = blackStart.distanceTo(blackEnd) > 0.5;
      redProbe.update({
        surfacePos: redCurrent,
        hoverHeight: redMoved ? 15 : 0,
        liftFactor: redMoved ? pState.liftFactor : 0,
        arcLift: redMoved ? pState.arcLift : 0,
        contact: redMoved ? pState.contact : 1,
        timeSec,
        showCable,
      });
      blackProbe.update({
        surfacePos: blackCurrent,
        hoverHeight: blackMoved ? 13 : 0,
        liftFactor: blackMoved ? pState.liftFactor : 0,
        arcLift: blackMoved ? pState.arcLift * 0.7 : 0,
        contact: blackMoved ? pState.contact : 1,
        timeSec,
        showCable,
      });
    }

    if (showTargetRedGhost) {
      targetRedProbe.update({
        surfacePos: targetRedPos,
        hoverHeight: 4.5 + Math.sin(timeSec * 3.2) * 1.6,
        liftFactor: 1,
        arcLift: 0,
        contact: 0.6,
        timeSec,
        showCable: false,
      });
    }
    if (showTargetBlackGhost) {
      targetBlackProbe.update({
        surfacePos: targetBlackPos,
        hoverHeight: 4.2 + Math.sin(timeSec * 3.2 + 0.8) * 1.4,
        liftFactor: 1,
        arcLift: 0,
        contact: 0.55,
        timeSec,
        showCable: false,
      });
    }

    return { phase: lastPhase, animProgress };
  }

  function getLabelAnchors() {
    return {
      redVisible: redProbe.root.visible,
      blackVisible: blackProbe.root.visible,
      targetRedVisible: showTargetRedGhost,
      targetBlackVisible: showTargetBlackGhost,
      redPos: redProbe.getTipWorldPosition().add(new THREE.Vector3(0, 11, 0)),
      blackPos: blackProbe.getTipWorldPosition().add(new THREE.Vector3(0, 11, 0)),
      targetRedPos: targetRedProbe.getTipWorldPosition().add(new THREE.Vector3(0, 16, 0)),
      targetBlackPos: targetBlackProbe.getTipWorldPosition().add(new THREE.Vector3(0, 16, 0)),
    };
  }

  function setShowCable(val) {
    showCable = Boolean(val);
  }

  function dispose() {
    for (const p of [redProbe, blackProbe, targetRedProbe, targetBlackProbe]) {
      scene.remove(p.root, p.markerGroup);
      p.dispose();
    }
    scene.remove(guideArcLine);
    guideArcLine.geometry.dispose();
    guideArcMat.dispose();
  }

  return {
    attachModel,
    resolveMeta,
    resolveWorldPos,
    showPair,
    showLiveState,
    update,
    getLabelAnchors,
    setShowCable,
    getProgress: () => animProgress,
    getPhase: () => lastPhase,
    dispose,
  };
}
