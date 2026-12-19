import * as THREE from 'three';

/**
 * Create a procedural 3D multimeter test probe assembly whose local origin (0,0,0)
 * sits exactly at the needle tip and extends along +Y before tilting.
 */
export function createTestProbe({ role = 'red', color = 0xef4444, glowColor = 0xff5a5f, ghost = false } = {}) {
  const root = new THREE.Group();
  root.name = `probe-${role}${ghost ? '-ghost' : ''}`;

  // Tilted body pivot at tip (0,0,0)
  const pivot = new THREE.Group();
  root.add(pivot);

  const metalMat = new THREE.MeshStandardMaterial({
    color: ghost ? glowColor : 0xdbe3ec,
    metalness: ghost ? 0.25 : 0.88,
    roughness: ghost ? 0.28 : 0.2,
    emissive: ghost ? new THREE.Color(glowColor) : new THREE.Color(0x000000),
    emissiveIntensity: ghost ? 0.45 : 0,
    transparent: ghost,
    opacity: ghost ? 0.46 : 1,
    depthWrite: !ghost,
  });

  const bodyMat = new THREE.MeshStandardMaterial({
    color,
    metalness: 0.08,
    roughness: 0.42,
    emissive: ghost ? new THREE.Color(glowColor) : new THREE.Color(0x000000),
    emissiveIntensity: ghost ? 0.28 : 0,
    transparent: ghost,
    opacity: ghost ? 0.36 : 1,
    depthWrite: !ghost,
  });

  const darkRubberMat = new THREE.MeshStandardMaterial({
    color: ghost ? color : (role === 'red' ? 0x261417 : 0x101620),
    metalness: 0.05,
    roughness: 0.78,
    transparent: ghost,
    opacity: ghost ? 0.28 : 1,
    depthWrite: !ghost,
  });

  const accentMat = new THREE.MeshStandardMaterial({
    color: glowColor,
    emissive: new THREE.Color(glowColor),
    emissiveIntensity: ghost ? 0.9 : 0.35,
    roughness: 0.35,
    transparent: ghost,
    opacity: ghost ? 0.78 : 1,
    depthWrite: !ghost,
  });

  // Needle sharp tip: cone from y=0 to y=3.2
  const tipGeo = new THREE.ConeGeometry(0.42, 3.2, 20);
  tipGeo.rotateX(Math.PI); // tip points down to -Y, shift so tip is at y=0
  const tipMesh = new THREE.Mesh(tipGeo, metalMat);
  tipMesh.position.y = 1.6;
  tipMesh.castShadow = true;
  pivot.add(tipMesh);

  // Metal needle shaft: y=3.2 to y=13.5
  const shaftGeo = new THREE.CylinderGeometry(0.42, 0.42, 10.3, 20);
  const shaftMesh = new THREE.Mesh(shaftGeo, metalMat);
  shaftMesh.position.y = 3.2 + 5.15;
  shaftMesh.castShadow = true;
  pivot.add(shaftMesh);

  // Tapered front collar / insulation nose: y=13.5 to y=17.5
  const noseGeo = new THREE.CylinderGeometry(1.45, 0.65, 4.0, 24);
  const noseMesh = new THREE.Mesh(noseGeo, bodyMat);
  noseMesh.position.y = 15.5;
  noseMesh.castShadow = true;
  pivot.add(noseMesh);

  // Safety finger guard flange: y=17.5 to y=19.0
  const guardGeo = new THREE.CylinderGeometry(2.85, 2.55, 1.5, 28);
  const guardMesh = new THREE.Mesh(guardGeo, bodyMat);
  guardMesh.position.y = 18.25;
  guardMesh.castShadow = true;
  pivot.add(guardMesh);

  // Glowing collar ring near guard so active probe pops on dark background
  const ringGeo = new THREE.TorusGeometry(2.25, 0.22, 12, 32);
  ringGeo.rotateX(Math.PI / 2);
  const ringMesh = new THREE.Mesh(ringGeo, accentMat);
  ringMesh.position.y = 19.1;
  pivot.add(ringMesh);

  // Insulated grip handle: y=19.0 to y=42.0
  const handleGeo = new THREE.CylinderGeometry(1.85, 1.65, 23.0, 24);
  const handleMesh = new THREE.Mesh(handleGeo, bodyMat);
  handleMesh.position.y = 19.0 + 11.5;
  handleMesh.castShadow = true;
  pivot.add(handleMesh);

  // Rubber grip ribs (anti-slip)
  const ribGeo = new THREE.TorusGeometry(1.78, 0.16, 10, 24);
  ribGeo.rotateX(Math.PI / 2);
  for (let i = 0; i < 6; i++) {
    const rib = new THREE.Mesh(ribGeo, darkRubberMat);
    rib.position.y = 22 + i * 2.1;
    pivot.add(rib);
  }

  // Strain-relief boot: y=42.0 to y=48.0
  const bootGeo = new THREE.CylinderGeometry(0.95, 1.55, 6.0, 20);
  const bootMesh = new THREE.Mesh(bootGeo, darkRubberMat);
  bootMesh.position.y = 45.0;
  bootMesh.castShadow = true;
  pivot.add(bootMesh);

  // Curved silicone test lead cable sweeping away cleanly
  const cableDir = role === 'red' ? 1 : -1;
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 47.6, 0),
    new THREE.Vector3(cableDir * 2.5, 58, -4),
    new THREE.Vector3(cableDir * 12, 66, -16),
    new THREE.Vector3(cableDir * 28, 60, -34),
  ]);
  const cableGeo = new THREE.TubeGeometry(curve, 24, 0.62, 12, false);
  const cableMat = new THREE.MeshStandardMaterial({
    color: ghost ? glowColor : (role === 'red' ? 0xc82b2b : 0x1e293b),
    roughness: 0.68,
    metalness: 0.04,
    transparent: ghost,
    opacity: ghost ? 0.22 : 1,
    depthWrite: !ghost,
  });
  const cableMesh = new THREE.Mesh(cableGeo, cableMat);
  if (ghost) cableMesh.visible = false;
  pivot.add(cableMesh);

  // Ground-level pulsing target reticle & guide beam (stays at pad surface)
  const markerGroup = new THREE.Group();
  const innerRingMat = new THREE.MeshBasicMaterial({
    color: glowColor,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const innerRing = new THREE.Mesh(new THREE.RingGeometry(1.35, 1.95, 36), innerRingMat);
  innerRing.rotation.x = -Math.PI / 2;
  innerRing.position.y = 0.14;
  markerGroup.add(innerRing);

  const pulseRingMat = new THREE.MeshBasicMaterial({
    color: glowColor,
    transparent: true,
    opacity: 0.65,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const pulseRing = new THREE.Mesh(new THREE.RingGeometry(1.8, 2.35, 36), pulseRingMat);
  pulseRing.rotation.x = -Math.PI / 2;
  pulseRing.position.y = 0.16;
  markerGroup.add(pulseRing);

  const beamMat = new THREE.MeshBasicMaterial({
    color: glowColor,
    transparent: true,
    opacity: 0.25,
    depthWrite: false,
  });
  const beamGeo = new THREE.CylinderGeometry(0.18, 0.18, 1, 12, 1, true);
  const beamMesh = new THREE.Mesh(beamGeo, beamMat);
  markerGroup.add(beamMesh);

  // Tilt angle so probes look natural and never collide with camera or each other
  const tilt = new THREE.Euler(
    THREE.MathUtils.degToRad(role === 'red' ? -18 : -16),
    0,
    THREE.MathUtils.degToRad(role === 'red' ? -22 : 24),
    'YXZ',
  );
  pivot.rotation.copy(tilt);

  // Tip anchor offset in local root space (always 0,0,0)
  const tipWorldPos = new THREE.Vector3();

  function update({
    surfacePos,
    hoverHeight = 14,
    liftFactor = 0,
    arcLift = 0,
    contact = 1,
    timeSec = 0,
    showCable = true,
  }) {
    const lift = hoverHeight * liftFactor + arcLift * 9.0;
    root.position.set(surfacePos.x, surfacePos.y + lift, surfacePos.z);
    markerGroup.position.set(surfacePos.x, surfacePos.y, surfacePos.z);
    cableMesh.visible = ghost ? false : showCable;

    // Guide beam stretches between pad surface and probe tip when hovering
    if (lift > 0.35) {
      beamMesh.visible = true;
      beamMesh.scale.set(1, lift, 1);
      beamMesh.position.y = lift / 2;
      beamMat.opacity = 0.18 + 0.18 * (1 - Math.min(1, lift / 25));
    } else {
      beamMesh.visible = false;
    }

    // Subtle pulsing ring animation
    const wave = (timeSec * 1.65 + (role === 'red' ? 0 : 0.45)) % 1;
    const scale = 1.0 + wave * (contact > 0.6 ? 1.55 : 1.05);
    pulseRing.scale.setScalar(scale);
    pulseRingMat.opacity = (1 - wave) * (contact > 0.6 ? 0.72 : 0.48);

    // Stronger emissive ring on contact
    accentMat.emissiveIntensity = 0.25 + contact * 0.85;
    innerRingMat.opacity = 0.55 + contact * 0.4;

    root.getWorldPosition(tipWorldPos);
  }

  function dispose() {
    const geometries = new Set();
    const materials = new Set();
    for (const grp of [root, markerGroup]) {
      grp.traverse((obj) => {
        if (obj.geometry) geometries.add(obj.geometry);
        if (obj.material) {
          for (const m of [].concat(obj.material)) materials.add(m);
        }
      });
    }
    geometries.forEach((g) => g.dispose());
    materials.forEach((m) => m.dispose());
  }

  return {
    root,
    markerGroup,
    pivot,
    update,
    getTipWorldPosition: (out = new THREE.Vector3()) => out.copy(tipWorldPos),
    dispose,
  };
}
