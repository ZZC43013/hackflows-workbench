// Run only on an isolated test session with PCB1 open. Changes its selection.
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const assert=require('node:assert/strict');
const exec=require('node:util').promisify(require('node:child_process').execFile);
const express=require('../../viewer-prototype/node_modules/express');
const Zip=require('../../viewer-prototype/node_modules/adm-zip');
const session=process.argv[2];
assert.match(session||'',/^[a-f0-9-]{36}$/);
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hf-check-'));
const dir=path.join(tmp,'hackflows');
fs.mkdirSync(dir);
const src=path.resolve(__dirname,'../../viewer-prototype/exports/hackflows');
const manifest=require(path.join(src,'manifest.json'));
const nets='pcb_1_PCB1_nets.json';
const code=new Zip(__dirname+'/../Hackflows-Bridge.eext').readAsText('dist/index.js');
async function invoke(body){
 const file=path.join(tmp,'probe.js');
 fs.writeFileSync(file,body);
 const {stdout}=await exec('lceda-pro.exe',['invoke','--session',session,'--code-file',file],{timeout:45000});
 const out=JSON.parse(stdout);assert.equal(out.ok,true);return out.value;
}
const app=express();app.use(express.json());
require('../eda-bridge')(app,tmp);
const server=app.listen(18456,'127.0.0.1',async()=>{
 try{
 const live=await invoke(`const doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
 const cs=await eda.pcb_PrimitiveComponent.getAll();
 return {doc,parts:cs.map(c=>[c.getState_Designator(),c.getState_X()*0.0254,c.getState_Y()*0.0254])};`);
 assert.equal(live.doc.uuid,manifest.pcbs[0].uuid);
 const parts=require(path.join(src,nets)).components;
 assert.equal(live.parts.length,parts.length);
 for(const c of parts)assert(live.parts.some(([ref,x,y])=>ref===c.designator && Math.hypot(c.x-x,c.y-y)<0.01),c.designator);
 manifest.project.uuid=live.doc.parentProjectUuid;
 fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(manifest));
 fs.copyFileSync(path.join(src,nets),path.join(dir,nets));
 const scope={project:manifest.project.uuid,pcb:live.doc.uuid,version:manifest.exportedAt};
 const post=async(op,ref)=>{
 const r=await fetch('http://127.0.0.1:18456/api/eda/'+op,{method:'POST',headers:{'Content-Type':'application/json','X-Hackflows':'1'},body:JSON.stringify({...scope,ref})});
 assert.equal(r.status,200);return r.json()};
 const result=await invoke(code+`
 const a=eda.pcb_SelectControl;
 const tp=(await eda.pcb_PrimitiveComponent.getAll()).find(c=>c.getState_Designator()==='TP4');
 await a.clearSelected();await a.doSelectPrimitives([tp.getState_PrimitiveId()]);
 await edaEsbuildExportName.syncOnce();
 await new Promise(r=>setTimeout(r,650));
 await edaEsbuildExportName.syncOnce();
 await edaEsbuildExportName.syncOnce();
 return (await a.getAllSelectedPrimitives())[0]?.getState_Designator();`);
 console.log('EDA',result,await post('status'));
 assert.equal(result,'U1');assert.equal((await post('status')).outcome.state,'selected');
 }catch(e){console.error(e);process.exitCode=1}finally{server.close()}
});
let sent=false;
app.use(()=>{});
server.on('request',(_req,res)=>res.once('finish',async()=>{
 if(sent || !_req.url.endsWith('/sync') || res.statusCode!==200)return;
 sent=true;
 const scope={project:manifest.project.uuid,pcb:manifest.pcbs[0].uuid,version:manifest.exportedAt};
 async function call(op){
 const r=await fetch('http://127.0.0.1:18456/api/eda/'+op,{method:'POST',headers:{'Content-Type':'application/json','X-Hackflows':'1'},body:JSON.stringify({...scope,ref:'U1'})});
 return r.json();}
 const s=await call('status');console.log('FROM EDA',s.event);assert.equal(s.event.ref,'TP4');await call('locate');
}));

