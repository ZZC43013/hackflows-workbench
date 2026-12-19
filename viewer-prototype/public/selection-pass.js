import * as THREE from 'three';

// The OBJ exporter merges components by material. Render a depth-tested mask
// from the original triangles, excluding the laminate, silkscreen and pads.
export function makeSelectionPass(renderer) {
  const size = new THREE.Vector2();
  const mask = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const outline = new THREE.WebGLRenderTarget(1, 1, { depthBuffer:false });
  const bounds = new THREE.Vector4();
  const transform = new THREE.Matrix4();
  const side = { value: 1 };
  const surface = { value: 0 };
  const override = new THREE.ShaderMaterial({
    uniforms: { limits: { value: bounds }, toBoard: { value: transform }, sideSign: side, surface },
    side: THREE.DoubleSide,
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
      uniform vec4 limits;
      uniform float sideSign, surface;
      void main() {
        bool inXY = all(greaterThanEqual(board.xy,limits.xy)) && all(lessThanEqual(board.xy,limits.zw));
        float selected = inXY && (board.z-surface)*sideSign > 0.018 ? 1. : 0.;
        gl_FragColor = vec4(vec3(selected),1.);
      }`,
  });
  const overlay = new THREE.Scene();
  const ortho = new THREE.OrthographicCamera(-1,1,1,-1,0,1);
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
  overlay.add(new THREE.Mesh(new THREE.PlaneGeometry(2,2),ink));
  const screen = new THREE.Scene();
  screen.add(new THREE.Mesh(new THREE.PlaneGeometry(2,2), new THREE.ShaderMaterial({
    uniforms: { edge: {value:outline.texture} }, transparent:true, depthTest:false, depthWrite:false,
    vertexShader: ink.vertexShader,
    fragmentShader: 'uniform sampler2D edge; varying vec2 p; void main(){ gl_FragColor=texture2D(edge,p); }'
  })));
  ink.transparent = false;
  const black = new THREE.Color(0);
  let lastKey = '', lastGroup;
  return ({scene,camera,grid,modelGroup,connectionsGroup,selected3dComp: comp}) => {
    if (!modelGroup || !comp) return;
    renderer.getDrawingBufferSize(size);
    const key = [comp.designator,size.x,size.y,...camera.matrixWorld.elements,...camera.projectionMatrix.elements].join(',');
    if (lastGroup !== modelGroup || key !== lastKey) {
      const box = comp.physicalBox;
      bounds.set(box.minX,box.minY,box.maxX,box.maxY);
      side.value = comp.side === 'B' ? -1 : 1;
      surface.value = side.value < 0 ? -1.75 : 0;
      transform.copy(modelGroup.matrixWorld).invert();
      mask.setSize(size.x,size.y);
      outline.setSize(size.x,size.y);
      ink.uniforms.stepPx.value.set(renderer.getPixelRatio()/size.x,renderer.getPixelRatio()/size.y);
      const bg=scene.background, showGrid=grid.visible, showLines=connectionsGroup.visible;
      const target=renderer.getRenderTarget(), previous=scene.overrideMaterial;
      try {
        grid.visible=connectionsGroup.visible=false;
        scene.background=black;
        scene.overrideMaterial=override;
        renderer.setRenderTarget(mask);
        renderer.render(scene,camera);
        renderer.setRenderTarget(outline);
        const alpha=renderer.getClearAlpha();
        renderer.setClearAlpha(0);
        try { renderer.render(overlay,ortho); } finally { renderer.setClearAlpha(alpha); }
      } finally {
        renderer.setRenderTarget(target);
        scene.background=bg;
        scene.overrideMaterial=previous;
        grid.visible=showGrid;
        connectionsGroup.visible=showLines;
      }
      lastKey=key;
      lastGroup=modelGroup;
    }
    const clear=renderer.autoClear;
    renderer.autoClear=false;
    try { renderer.render(screen,ortho); } finally { renderer.autoClear=clear; }
  };
}
