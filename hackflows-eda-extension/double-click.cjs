// Apply to a disposable workbench copy only.
const fs=require('node:fs');
module.exports=function install(file){
 let s=fs.readFileSync(file,'utf8');
 if(s.includes('function hfToggleDetail('))return;
 function add(from,to){
  if(!s.includes(from))throw Error('查看器接口变化 '+from);
  s=s.replace(from,()=>to);
 }
 add('let downButton = -1;',`let downButton = -1;
  let lastHit=null, previousHit=null, dragged=false;
  renderer.domElement.addEventListener('pointermove',e=>{
    if(e.buttons && Math.hypot(e.clientX-downPos.x,e.clientY-downPos.y)>4)dragged=true;
  });
  renderer.domElement.addEventListener('pointercancel',()=>{lastHit=null;downButton=-1});
  renderer.domElement.addEventListener('dblclick',e=>{
    if(e.button!==0 || !lastHit || lastHit!==previousHit || lastHit!==state.selected3dComp)return;
    e.preventDefault();
    hfToggleDetail(lastHit);
    lastHit=previousHit=null;
  });`);
 add('downButton = e.button;', 'downButton = e.button; dragged=false;');
 add('if (downButton !== 0', 'previousHit=lastHit;lastHit=null;\n    if (dragged || downButton !== 0');
 add('select3dComponent(result.component.designator,', 'lastHit=select3dComponent(result.component.designator,');
 add('function focus3dOnComponent(comp) {',`function hfToggleDetail(comp,force=false){
  const {camera,controls}=state.three;
  const old=state.hfDetail;
  if(!force && old?.comp===comp){
    camera.fov=old.fov;camera.updateProjectionMatrix();
    camera.position.copy(old.eye);controls.target.copy(old.target);controls.update();
    state.hfDetail=null;return;
  }
  state.hfDetail=old ? {...old,comp} : {comp,fov:camera.fov,eye:camera.position.clone(),target:controls.target.clone()};
  focus3dOnComponent(comp);
}
function focus3dOnComponent(comp) {`);
 add('function setCameraPreset(preset) {','function setCameraPreset(preset) {\n  state.hfDetail=null;');
 add('if (state.savedView && state.three && source !== \'project-reset\') {',"if (state.savedView && state.three && source === 'restore-view') {");
 add('focusSelected:()=>{if(state.selected3dComp)focus3dOnComponent(state.selected3dComp)}','focusSelected:()=>{if(state.selected3dComp)hfToggleDetail(state.selected3dComp,true)}');
 add('const desiredDist = Math.max(span*1.9,Math.max(state.modelHalfSize.x,state.modelHalfSize.z)*0.55/Math.tan(camera.fov*Math.PI/360))','const desiredDist = Math.max(span*1.9,Math.max(state.modelHalfSize.x,state.modelHalfSize.z)*0.38/Math.tan(21*Math.PI/180))');
 fs.writeFileSync(file,s);
};
