const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const src=path.resolve(__dirname,'../viewer-prototype');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hf-follow-'));
for(const name of ['public','server.js','cli-exporter.js','board-query']){
 fs.cpSync(path.join(src,name),path.join(dir,name),{recursive:true});
}
process.env.NODE_PATH=path.join(src,'node_modules');
require('node:module').Module._initPaths();
const session=process.argv[2];
if(process.env.HF_RESUME && process.env.HF_SNAPSHOT)fs.cpSync(process.env.HF_SNAPSHOT,path.join(dir,'exports','active'),{recursive:true});
const port=session?18457:Number(process.env.HF_UI_PORT||18458);
if(!Number.isInteger(port)||port<1024||port>65535||port===18456||(!session&&port===18457))throw Error('Invalid HF_UI_PORT');
function patch(file,from,to){
 const f=path.join(dir,file),s=fs.readFileSync(f,'utf8');
 if(!s.includes(from))throw Error('工作台已变化 '+from);
 fs.writeFileSync(f,s.replaceAll(from,()=>to));
}
const q=JSON.stringify;
patch('server.js','app.use(express.json());',`
${process.env.HF_DEBUG==='1'?"app.use('/api/debug/frame',express.json({limit:'2mb'}));app.use('/api/debug',express.json());require("+q(path.join(__dirname,'debug-host.cjs'))+").install(app,EXPORTS_ROOT);":""}
app.use(express.json());
app.use((req,res,next)=>{res.set('Cache-Control','no-store');next()});
require(${q(path.join(__dirname,'auto.cjs'))})(app,EXPORTS_ROOT,${q({session,always:!!session})});
${session?"require("+q(path.join(__dirname,'eda-bridge.js'))+")(app,EXPORTS_ROOT,Date.now,'active');":"require("+q(path.join(__dirname,'attach.cjs'))+")(app,express,EXPORTS_ROOT,18456,'active');"}
app.post('/api/export',(_,res)=>res.sendStatus(403));
app.use('/vendor/three',express.static(${q(path.join(src,'node_modules/three'))}));`);
const serverFile=path.join(dir,'server.js');
const serverSource=fs.readFileSync(serverFile,'utf8');
const start=serverSource.lastIndexOf('function onListening()');
if(start<0)throw Error('Viewer startup changed');
fs.writeFileSync(serverFile,serverSource.slice(0,start)+`
function listenUi(port){
  const ui=app.listen(port,'127.0.0.1',()=>{
    console.log('http://127.0.0.1:'+ui.address().port+'/console.html');
  });
  ui.on('error',err=>{
    if(err.code==='EADDRINUSE' && port===18458)return listenUi(0);
    throw err;
  });
}
listenUi(PORT);`);
const nativeViewer=fs.readFileSync(path.join(dir,'public/app.js'),'utf8').includes('edaContext:'); if(!nativeViewer)patch('public/app.js','getState: () => ({',`getState: () => ({
 edaContext:{project:state.bundle?.manifest?.project?.uuid,pcb:state.bundle?.manifest?.pcbs?.[0]?.uuid,version:state.bundle?.manifest?.exportedAt},`);
patch('public/console.html','</header>','</header><script type="module" src="/auto-panel.js"></script><script type="module" src="/panel.js"></script>');
patch('public/console.js',"new EventSource('http://127.0.0.1:8766/stream')","new EventTarget()");
for(const file of ['panel.js','auto-panel.js'])fs.copyFileSync(path.join(__dirname,file),path.join(dir,'public',file));
patch('public/panel.js',"'hackflows'","'active'");
patch('public/panel.js','等待 Hackflows 快照','等待快照');
process.env.PORT=String(port);

patch('public/console.js',"viewer.addEventListener('load', mountViewerBridge);","viewer.addEventListener('load', () => { viewerBoundWindow=null; mountViewerBridge(); });");
patch('public/panel.js','if(!s?.componentCount','if(frame.style.visibility==="hidden" || !s?.componentCount');

if(!nativeViewer){patch('public/app.js','if (focus) focus3dOnComponent(comp);','if (focus && source==="manual-focus") focus3dOnComponent(comp);');
patch('public/app.js','setCameraPreset: (preset) => setCameraPreset(preset),',
 'fitBoard:()=>setCameraPreset(state.referenceMeshes?"reference":"iso"),focusSelected:()=>{if(state.selected3dComp)focus3dOnComponent(state.selected3dComp)},setCameraPreset: (preset) => setCameraPreset(preset),');
patch('public/app.js','edaContext:{project:', 'cameraPose:state.three?[...state.three.camera.position.toArray(),...state.three.controls.target.toArray()].map(n=>+n.toFixed(4)):null,edaContext:{project:');
patch('public/app.js','const desiredDist = Math.max(15, span * 1.9 / Math.min(1,camera.aspect));',
 'const desiredDist = Math.max(span*1.9,Math.max(state.modelHalfSize.x,state.modelHalfSize.z)*0.55/Math.tan(camera.fov*Math.PI/360))/Math.min(1,camera.aspect);');
}else{
 patch('public/app.js','focusSelected: () =>','fitBoard:()=>setCameraPreset(state.referenceMeshes?"reference":"iso"),focusSelected: () =>');
 patch('public/auto-panel.js','/?embed=1&v=','/?embed=1&bundle=active&v=');
}
for(const file of ['workbench.mjs','agent-tool.mjs']) fs.copyFileSync(path.join(__dirname,file),path.join(dir,'public',file));
fs.appendFileSync(path.join(dir,'public','panel.js'),`
import {createLocateTool} from '/agent-tool.mjs';
window.hackflowsEda=Object.freeze({locate:async (ref,options={})=>{
 const s=frame.contentWindow.__hackflowsViewer?.getState();
 if(!s?.edaContext || !s.modelLoaded || frame.style.visibility==='hidden')throw Error('等待模型就绪');
 const c=s.edaContext;
 return createLocateTool({project:{uuid:c.project},pcbs:[{uuid:c.pcb}],exportedAt:c.version})({...options,ref});
}});`);
if(!nativeViewer)require('./double-click.cjs')(path.join(dir,'public/app.js'));
require('./selection.cjs')(dir);
require(path.join(dir,'server.js'));





