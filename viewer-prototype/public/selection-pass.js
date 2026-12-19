import * as THREE from 'three';

// The OBJ exporter merges components by material. Render a depth-tested mask
// from the original triangles, excluding the laminate, silkscreen and pads.
// Supports highlighting multiple components at once (e.g. DM40A probe contacts)
// and an optional xray pass so back-side components remain visible through the board.
const MAX_HIGHLIGHTS = 8;

export function makeSelectionPass(renderer, { xray = false } = {}) {
  const size = new THREE.Vector2();
  const mask = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const outline = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  const transform = new THREE.Matrix4();
  const limits = Array.from({ length: MAX_HIGHLIGHTS }, () => new THREE.Vector4());
  const sideSign = new Array(MAX_HIGHLIGHTS).fill(1);
  const surfaces = new Array(MAX_HIGHLIGHTS).fill(0);
  const count = { value: 0 };
  const override = new THREE.ShaderMaterial({
    uniforms: {
      limits: { value: limits },
      toBoard: { value: transform },
      sideSign: { value: sideSign },
      surfaces: { value: surfaces },
      count,
    },
    side: THREE.DoubleSide,
    depthTest: !xray,
    depthWrite: !xray,
    vertexShader: `
      uniform mat4 toBoard;
      varying vec3 board;
      void main() {
        vec4 world = modelMatrix * vec4(position,1.);
        board = (toBoard * world).xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }`,
    fragmentShader: `
      varying vec3 board;
      uniform vec4 limits[${MAX_HIGHLIGHTS}];
      uniform float sideSign[${MAX_HIGHLIGHTS}];
      uniform float surfaces[${MAX_HIGHLIGHTS}];
      uniform int count;
      void main() {
        float selected = 0.;
        for (int i = 0; i < ${MAX_HIGHLIGHTS}; i++) {
          if (i >= count) break;
          bool inXY = all(greaterThanEqual(board.xy, limits[i].xy)) &&
                      all(lessThanEqual(board.xy, limits[i].zw));
          if (inXY && (board.z - surfaces[i]) * sideSign[i] > 0.018) {
            selected = 1.;
            break;
          }
        }
        ${xray ? 'if (selected < 0.5) discard;' : ''}
        gl_FragColor = vec4(vec3(selected), 1.);
      }`,
  });
  const overlay = new THREE.Scene();
  const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const ink = new THREE.ShaderMaterial({
    transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
    uniforms: { silhouette: { value: mask.texture }, stepPx: { value: new THREE.Vector2() } },
    vertexShader: 'varying vec2 p; void main(){p=uv; gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: `
      varying vec2 p;
      uniform sampler2D silhouette;
      uniform vec2 stepPx;
      float sampleRing(float r) {
        float s=0.;
        for(int i=0;i<12;i++) {
          float a=float(i)*0.5235987756;
          s=max(s,texture2D(silhouette,p+vec2(cos(a),sin(a))*stepPx*r).r);
        }
        return s;
      }
      void main(){
        if(texture2D(silhouette,p).r>.5) discard;
        float core=max(sampleRing(1.),sampleRing(1.8));
        float edge=sampleRing(2.9);
        if(max(core,edge)<.5) discard;
        gl_FragColor=mix(vec4(.015,.12,.15,.85),vec4(.04,1.,.80,.98),core);
      }`,
  });
  overlay.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), ink));
  const screen = new THREE.Scene();
  screen.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: { edge: { value: outline.texture } }, transparent: true, depthTest: false, depthWrite: false,
    vertexShader: ink.vertexShader,
    fragmentShader: 'uniform sampler2D edge; varying vec2 p; void main(){ gl_FragColor=texture2D(edge,p); }',
  })));
  ink.transparent = false;
  const black = new THREE.Color(0);
  let lastKey = '', lastGroup;
  return ({ scene, camera, grid, modelGroup, connectionsGroup, probeLayer, selected3dComp, components }) => {
    const list = (Array.isArray(components) ? components : [selected3dComp]).filter(Boolean).slice(0, MAX_HIGHLIGHTS);
    if (!modelGroup || !list.length) return;
    renderer.getDrawingBufferSize(size);
    const key = [
      list.map((comp) => comp.designator).join('+'),
      size.x,
      size.y,
      ...camera.matrixWorld.elements,
      ...camera.projectionMatrix.elements,
    ].join(',');
    if (lastGroup !== modelGroup || key !== lastKey) {
      count.value = list.length;
      for (let i = 0; i < list.length; i++) {
        const box = list[i].physicalBox;
        const sign = list[i].side === 'B' ? -1 : 1;
        limits[i].set(box.minX, box.minY, box.maxX, box.maxY);
        sideSign[i] = sign;
        surfaces[i] = sign < 0 ? -1.75 : 0;
      }
      transform.copy(modelGroup.matrixWorld).invert();
      mask.setSize(size.x, size.y);
      outline.setSize(size.x, size.y);
      ink.uniforms.stepPx.value.set(renderer.getPixelRatio() / size.x, renderer.getPixelRatio() / size.y);
      const bg = scene.background, showGrid = grid.visible, showLines = connectionsGroup.visible;
      const showProbes = probeLayer?.visible;
      const target = renderer.getRenderTarget(), previous = scene.overrideMaterial;
      try {
        grid.visible = connectionsGroup.visible = false;
        if (probeLayer) probeLayer.visible = false;
        scene.background = black;
        scene.overrideMaterial = override;
        renderer.setRenderTarget(mask);
        renderer.render(scene, camera);
        renderer.setRenderTarget(outline);
        const alpha = renderer.getClearAlpha();
        renderer.setClearAlpha(0);
        try { renderer.render(overlay, ortho); } finally { renderer.setClearAlpha(alpha); }
      } finally {
        renderer.setRenderTarget(target);
        scene.background = bg;
        scene.overrideMaterial = previous;
        grid.visible = showGrid;
        connectionsGroup.visible = showLines;
        if (probeLayer) probeLayer.visible = showProbes;
      }
      lastKey = key;
      lastGroup = modelGroup;
    }
    const clear = renderer.autoClear;
    renderer.autoClear = false;
    try { renderer.render(screen, ortho); } finally { renderer.autoClear = clear; }
  };
}
