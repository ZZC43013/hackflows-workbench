// Inject only into the disposable viewer created by the extension.
function selectGroup(refs,source='eda'){
  if(refs?.length>64){window.dispatchEvent(new CustomEvent('hf-limit'));return false}
  if(!Array.isArray(refs)||new Set(refs).size!==refs.length)return false;
  const list=refs.map(ref=>state.catalog.get(ref));
  if(list.some(c=>!c))return false;
  if(!list.length){clear3dSelection({source});return true}
  return !!select3dComponent(refs.at(-1),{source,group:list});
}
function selectCircuit(net,source='eda'){
  if(!net||!(state.netEndpoints.has(net)||state.netsData?.tracks?.some(t=>t.net===net)||state.netsData?.vias?.some(v=>v.net===net)))return false;
  state.selected3dComp=null;
  state.selectedGroup=[];
  state.ambiguousCandidates=[];
  state.selectedPad3d=null;
  state.activeNet3d=net;
  const group=circuitRefs(net);
  state.netGroup=group.length<=64?group.map(ref=>state.catalog.get(ref)):[];
  const input=document.querySelector('#search3dInput');
  if(input)input.value='';
  render3dHighlightAndInspector();
  emitSelectionEvent(source);
  return true;
}
function circuitRefs(net){
  return [...state.catalog.values()].filter(c=>c.nets.includes(net)).map(c=>c.designator);
}
function boxSelect(canvas,camera){
  const box=document.createElement('div');
  box.style.cssText='position:fixed;pointer-events:none;border:1px solid #67efd5;background:#45ead822;z-index:9999;display:none';
  document.body.append(box);
  let start;
  function end(){start=null;box.style.display='none'}
  canvas.addEventListener('pointerdown',e=>{
    if(!e.shiftKey||e.button!==0||!state.modelGroup)return;
    start={x:e.clientX,y:e.clientY,id:e.pointerId};
    canvas.setPointerCapture(e.pointerId);
  },true);
  canvas.addEventListener('pointermove',e=>{
    if(start?.id!==e.pointerId)return;
    e.stopImmediatePropagation();
    const w=Math.abs(e.clientX-start.x),h=Math.abs(e.clientY-start.y);
    if(Math.hypot(w,h)<5)return;
    Object.assign(box.style,{display:'block',left:Math.min(e.clientX,start.x)+'px',top:Math.min(e.clientY,start.y)+'px',width:w+'px',height:h+'px'});
  },true);
  canvas.addEventListener('pointerup',e=>{
    if(start?.id!==e.pointerId)return;
    const a=start;end();
    if(Math.hypot(e.clientX-a.x,e.clientY-a.y)<5)return;
    const rect=canvas.getBoundingClientRect();
    const refs=new Set(e.ctrlKey||e.metaKey?(state.selectedGroup||[]).map(c=>c.designator):[]);
    for(const c of state.catalog.values()){
      const p=state.modelGroup.localToWorld(new THREE.Vector3(c.x,c.y,c.side==='B'?-1.75:0)).project(camera);
      const x=rect.left+(1+p.x)*rect.width/2,y=rect.top+(1-p.y)*rect.height/2;
      if(Math.abs(p.z)<=1 && (x-a.x)*(x-e.clientX)<=0 && (y-a.y)*(y-e.clientY)<=0)refs.add(c.designator);
    }
    selectGroup([...refs],'multi');
  },true);
  canvas.addEventListener('pointercancel',end);
  canvas.addEventListener('lostpointercapture',end);
}
function pickCopper(x,y,bottom){
  let best=0.8,net=null;
  for(const t of state.netsData?.tracks||[]){
    if((t.layer===2)!==bottom)continue;
    const dx=t.x2-t.x1,dy=t.y2-t.y1;
    const u=Math.max(0,Math.min(1,((x-t.x1)*dx+(y-t.y1)*dy)/(dx*dx+dy*dy||1)));
    const d=Math.hypot(x-t.x1-dx*u,y-t.y1-dy*u);
    if(t.net && d<best){best=d;net=t.net}
  }
  for(const v of state.netsData?.vias||[]){
    const d=Math.hypot(x-v.x,y-v.y);
    if(v.net && d<best){best=d;net=v.net}
  }
  if(net)selectCircuit(net,'net');
}
module.exports=function install(dir){
 const fs=require('node:fs'),path=require('node:path');
 const file=path.join(dir,'public/app.js'),pass=path.join(dir,'public/selection-pass.js');
 let app=fs.readFileSync(file,'utf8'),mask=fs.readFileSync(pass,'utf8');
 if(app.includes('function selectGroup('))return;
 function edit(src,a,b){
   if(typeof a==='string'?!src.includes(a):!a.test(src))throw Error('Viewer hook missing '+a);
   return src.replace(a,()=>b);
 }
 const patch=(a,b)=>app=edit(app,a,b);
 const shader=(a,b)=>mask=edit(mask,a,b);
 app=edit(app,/function render3dHighlightAndInspector\(\) \{\s+const comp = state.selected3dComp;\s+if \(!comp\) return;/,'function render3dHighlightAndInspector() { const comp=state.selected3dComp; if(!comp && !state.activeNet3d)return;');
 patch('ep.designator === comp.designator &&','ep.designator === comp?.designator &&');
 patch('if (state.showFlylines3d) {','if (comp && state.showFlylines3d) {');
 patch('function select3dComponent(',[selectGroup,selectCircuit,pickCopper,circuitRefs,boxSelect].join('\n')+'\nfunction select3dComponent(');
 patch("selectedPad = null, source = 'inspector'","selectedPad = null, group = null, source = 'inspector'");
 patch('const drawSelection = makeSelectionPass(renderer);','boxSelect(renderer.domElement,camera); const drawSelection = makeSelectionPass(renderer);');
 const nativeGroups=app.includes('components:[state.selected3dComp]');
 if(nativeGroups){
   patch('if (state.selected3dComp) drawSelection({scene,camera,grid,probeLayer:state.probeOverlay?.layer,...state,components:[state.selected3dComp]});',`
    const group=state.selected3dComp?(state.selectedGroup?.length?state.selectedGroup:[state.selected3dComp]):state.activeNet3d?state.netGroup:null;
    if(group?.length)drawSelection({scene,camera,grid,probeLayer:state.probeOverlay?.layer,...state,components:group});`);
 }else patch('if (state.selected3dComp) drawSelection({scene,camera,grid,...state});',`
    const group=state.activeNet3d && !state.selected3dComp ? state.netGroup : null;
    if(group?.length)drawSelection({scene,camera,grid,...state,selectedGroup:group,selected3dComp:group[0]});
    else if(state.selected3dComp)drawSelection({scene,camera,grid,...state});`);
 patch('state.selected3dComp = comp;', 'state.selectedGroup=group||[comp]; state.selected3dComp = comp;');
 patch("if (state.savedView && state.three && source !== 'project-reset')", "state.selectedGroup=[]; if (state.savedView && state.three && !['project-reset','eda','multi'].includes(source))");
 patch('function renderAmbiguousCandidates(candidates) {','function renderAmbiguousCandidates(candidates) { state.selectedGroup=[];');
 patch('const result = pickComponentAtPoint(state.catalog, localPt.x',`
    if(e.altKey){
      const ray=raycaster.ray.clone().applyMatrix4(state.modelGroup.matrixWorld.clone().invert());
      const bottom=ray.direction.z>0;
      const point=ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,0,1),bottom?1.75:0),new THREE.Vector3());
      if(!point)return;
      let best=0.65,hitPin;
      for(const c of state.catalog.values())for(const pin of c.pins||[]){
        if((pin.side==='B')!==bottom)continue;
        const d=Math.hypot(point.x-pin.x,point.y-pin.y);
        if(d<best && pin.net){best=d;hitPin={c,pin}}
      }
      if(hitPin)select3dComponent(hitPin.c.designator,{activeNet:hitPin.pin.net,selectedPad:hitPin.pin.padNumber,source:'pad'});
      else pickCopper(point.x,point.y,bottom);
      return;
    }
    const result = pickComponentAtPoint(state.catalog, localPt.x`);
 patch('lastHit = select3dComponent(result.component.designator',`
      if(e.ctrlKey||e.metaKey||e.shiftKey){
        const set=new Set((state.selectedGroup||[]).map(c=>c.designator));
        const ref=result.component.designator;
        if(set.has(ref))set.delete(ref);else set.add(ref);
        selectGroup([...set],'multi');return;
      }
      lastHit = select3dComponent(result.component.designator`);
 patch('window.__hackflowsViewer = {',`window.__hackflowsViewer = {
  selectGroup,selectCircuit,circuitRefs,
  invertGroup:()=>selectGroup([...state.catalog.values()].filter(c=>!state.selectedGroup?.includes(c)).map(c=>c.designator),'multi'),
  getSelection:()=> (state.selectedGroup||[]).map(c=>c.designator),
  getNets:()=>[...new Set([...state.netEndpoints.keys(),...(state.netsData?.tracks||[]).map(t=>t.net),...(state.netsData?.vias||[]).map(v=>v.net)])].filter(Boolean).sort(),`);
 patch("emitSelectionEvent('inspector');\n}".replaceAll('\n',app.includes('\r\n')?'\r\n':'\n'),"emitSelectionEvent('net-toggle');\n}");
 if(nativeGroups){
   shader('const MAX_HIGHLIGHTS = 8;','const MAX_HIGHLIGHTS = 64;');
 }else{
 shader('const bounds = new THREE.Vector4();','const boxes=Array.from({length:64},()=>new THREE.Vector4()), faces=new Float32Array(64), count={value:0};');
 shader('limits: { value: bounds },','boxes:{value:boxes}, faces:{value:faces}, count,');
 shader('uniform vec4 limits;', 'uniform vec4 boxes[64]; uniform float faces[64]; uniform int count;');
 shader('bool inXY =',`float selected=0.;
        for(int i=0;i<64;i++){
          if(i>=count)break;
          vec4 limits=boxes[i];
          bool inXY =`);
 shader('float selected = inXY && (board.z-surface)*sideSign > 0.018 ? 1. : 0.;',`
          if(inXY && (faces[i]>0. ? board.z : -1.75-board.z)>0.018){selected=1.;break;}
        }`);
 shader('selected3dComp: comp})','selected3dComp: comp,selectedGroup})');
 shader('const key = [comp.designator,','const list=selectedGroup?.length?selectedGroup:[comp]; const key = [JSON.stringify(list.map(c=>c.designator)),');
 shader('bounds.set(box.minX,box.minY,box.maxX,box.maxY);',`count.value=list.length;
      list.forEach((c,i)=>{const b=c.physicalBox;boxes[i].set(b.minX,b.minY,b.maxX,b.maxY);faces[i]=c.side==='B'?-1:1});`);
 }
 fs.writeFileSync(file,app);fs.writeFileSync(pass,mask);
};
