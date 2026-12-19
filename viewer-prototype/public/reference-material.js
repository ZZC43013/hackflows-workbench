import * as THREE from 'three';

// The board SVG produced by pcb-stackup is mirrored for bottom viewing.
// Reuse only its aperture definitions, in unmirrored PCB coordinates.
async function apertureMap(url, side, width, height) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Missing solder mask: ' + side);
  const doc = new DOMParser().parseFromString(await response.text(), 'image/svg+xml');
  const svg = doc.documentElement;
  const defs = svg.querySelector('defs');
  const id = defs?.querySelector('[id$="_'+side+'_soldermask"]')?.id;
  if (!id || !/^[\w-]+$/.test(id)) throw new Error('Missing aperture group');
  const [x,y,w,h] = svg.getAttribute('viewBox').trim().split(/\s+/).map(Number);
  if (x || y || Math.abs(w-width*1000)>1 || Math.abs(h-height*1000)>1) throw new Error('Board origin or units mismatch');
  const pixels = Math.min(4096, Math.round(width*40));
  const data = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="'+pixels+'" height="'+Math.round(pixels*h/w)+'" viewBox="0 0 '+w+' '+h+'" stroke-width="0" stroke-linecap="round" stroke-linejoin="round" fill-rule="evenodd">'+
    new XMLSerializer().serializeToString(defs)+'<use xlink:href="#'+id+'" fill="white" stroke="white"/></svg>';
  const blob = URL.createObjectURL(new Blob([data], {type:'image/svg+xml'}));
  try {
    const img = new Image();
    img.src = blob;
    await img.decode();
    const texture = new THREE.Texture(img);
    texture.flipY = false;
    texture.anisotropy = 4;
    texture.needsUpdate = true;
    return texture;
  } finally { URL.revokeObjectURL(blob); }
}

export async function loadReferenceLayers(bundle, pcb) {
  const meta = pcb.gerberRender;
  // This palette is calibrated only for the supplied blue Hackflows board.
  if (bundle.manifest.project?.name?.toLowerCase() !== 'hackflows' ||
      meta?.units !== 'mm' || meta.width !== 100 || meta.height !== 80 ||
      !meta.topSvg || !meta.bottomSvg) return null;
  const results = await Promise.allSettled(['top','bottom'].map(side =>
    apertureMap(bundle.baseUrl+'/'+meta[side+'Svg'],side,meta.width,meta.height)));
  if (results.some(r=>r.status !== 'fulfilled')) {
    for (const r of results) r.value?.dispose();
    console.warn('无法核对阻焊开窗，保留导出材质');
    return null;
  }
  return { top: results[0].value, bottom: results[1].value, size:new THREE.Vector2(meta.width,meta.height) };
}

function referenceMaterial(src, board, layers) {
  const material = new THREE.ShaderMaterial({
    name: src.name + '_reference',
    uniforms: {
      kd: { value:src.color.clone().convertLinearToSRGB() },
      topMask:{value:layers.top}, bottomMask:{value:layers.bottom}, size:{value:layers.size},
      alpha:{value:src.opacity}
    },
    side: THREE.DoubleSide, toneMapped:false,
    defines: board ? {PCB_SURFACE:1} : {},
    vertexShader: `
      varying vec3 local, facing;
      void main(){
        local=position;
        facing=normalMatrix*normal;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader: `
      varying vec3 local, facing;
      uniform vec3 kd;
      uniform sampler2D topMask,bottomMask;
      uniform vec2 size;
      uniform float alpha;
      void main(){
        float light=abs(normalize(facing).z);
        vec3 color=kd*(0.47+0.60*light);
        #ifdef PCB_SURFACE
          float tilt=abs(viewMatrix[1].z);
          float shade=0.18+0.82*tilt;
          bool top=local.z>-.5;
          bool lateral=abs(normalize(cross(dFdx(local),dFdy(local))).z)<0.5;
          if(lateral) {
            color=vec3(.62,.62,.36)*(.39+.59*light);
          } else if(abs(local.z)<0.01) {
            color=vec3(min(1.,shade*1.09));
          } else {
            bool copper=abs(local.z+.05)<.012 || abs(local.z+1.75)<.012;
            vec2 uv=local.xy/size;
            float opening=top ? texture2D(topMask,uv).a : texture2D(bottomMask,uv).a;
            vec3 blue=copper ? vec3(0.,92.,181.) : vec3(0.,40.,102.);
            color=mix(blue,vec3(196.,159.,58.),copper ? opening : 0.)*shade/255.;
          }
        #endif
        gl_FragColor=vec4(color,alpha);
      }`
  });
  material.opacity=src.opacity;
  material.transparent=src.transparent;
  return material;
}

// Keep the source positions, normals, groups and UVs untouched. Only swap materials.
export function buildReferenceMeshes(source, layers) {
  let matched = 0;
  const meshes=source.map(child=>{
    const clone=child.clone(true);
    clone.traverse(mesh=>{
      if (!mesh.isMesh) return;
      const {attributes,groups,index}=mesh.geometry;
      const src=[].concat(mesh.material);
      const boxes=src.map(()=>new THREE.Box3());
      const v=new THREE.Vector3();
      for (const g of groups) {
        for(let i=g.start;i<g.start+g.count;i++)
          boxes[g.materialIndex].expandByPoint(v.fromBufferAttribute(attributes.position,index?index.getX(i):i));
      }
      const mats=src.map((m,i)=>{
        const {min,max}=boxes[i];
        const board=max.x-min.x>layers.size.x*.95 && max.y-min.y>layers.size.y*.95 &&
          max.z<=.01 && min.z>=-1.76 && (Math.abs(min.z+.05)<.01 || Math.abs(min.z+1.75)<.01);
        if (board) matched++;
        return referenceMaterial(m,board,layers);
      });
      mesh.material=Array.isArray(mesh.material)?mats:mats[0];
    });
    return clone;
  });
  return matched===2 ? meshes : null;
}
