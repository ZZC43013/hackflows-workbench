// Only the disposable copy is patched. No EDA export or instrument connection.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const src=path.resolve(__dirname,'../viewer-prototype');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hf-eda-'));
for(const name of ['public','server.js','cli-exporter.js','board-query','exports/hackflows']){
  fs.cpSync(path.join(src,name),path.join(dir,name),{recursive:true});
}
process.env.NODE_PATH=path.join(src,'node_modules');
require('node:module').Module._initPaths();
function patch(name,from,to){
  const f=path.join(dir,name), before=fs.readFileSync(f,'utf8');
  if(!before.includes(from)) throw Error('工作台接口已变化 '+from);
  fs.writeFileSync(f,before.replace(from,()=>to));
}
const literal=JSON.stringify;
patch('server.js','app.use(express.json());',`app.use(express.json());
${process.env.HF_TEST_PREVIEW==='1'?"require("+literal(path.join(__dirname,'eda-bridge.js'))+")(app,EXPORTS_ROOT);":"require("+literal(path.join(__dirname,'attach.cjs'))+")(app,express,EXPORTS_ROOT);"}
app.post('/api/export',(_,res)=>res.sendStatus(403));
app.use('/vendor/three',express.static(${literal(path.join(src,'node_modules/three'))}));`);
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
patch('public/app.js','getState: () => ({',`getState: () => ({
    edaContext: {project:state.bundle?.manifest?.project?.uuid,pcb:state.bundle?.manifest?.pcbs?.[0]?.uuid,version:state.bundle?.manifest?.exportedAt},`);
patch('public/console.html','</header>','</header><script type="module" src="/panel.js"></script>');
patch('public/console.js',"new EventSource('http://127.0.0.1:8766/stream')","new EventTarget()");
fs.copyFileSync(path.join(__dirname,'panel.js'),path.join(dir,'public/panel.js'));
for(const file of ['workbench.mjs','agent-tool.mjs'])fs.copyFileSync(path.join(__dirname,file),path.join(dir,'public',file));
fs.appendFileSync(path.join(dir,'public/panel.js'),`
import {createLocateTool} from './agent-tool.mjs';
window.hackflowsEda={locate:(ref,options)=>{const c=view().getState().edaContext;return createLocateTool({project:{uuid:c.project},pcbs:[{uuid:c.pcb}],exportedAt:c.version})({...options,ref})}};`);
const port=18458;
process.env.PORT=String(port);
require('./selection.cjs')(dir);
require(path.join(dir,'server.js'));
