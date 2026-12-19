const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const express=require('../../viewer-prototype/node_modules/express');
const sid=process.env.HF_ISOLATED_SESSION;
test('schematic network readback, query and group selection',async t=>{
 const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'hf-sch-test-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 async function invoke(code){
   const file=path.join(root,'probe.js');fs.writeFileSync(file,code);
   const {stdout}=await require('node:util').promisify(require('node:child_process').execFile)('lceda-pro.exe',
     ['invoke','--session',sid,'--code-file',file,'--args',JSON.stringify({hfNav:{client:'test',port:18457}})],{windowsHide:true});
   const r=JSON.parse(stdout);assert.ok(r.ok,stdout);return r.value;
 }
 const {board,page}=sid?await invoke(`
 const board=(await eda.dmt_Pcb.getAllPcbsInfo())[0],page=(await eda.dmt_Schematic.getAllSchematicPagesInfo())[0];
 const e=eda.dmt_EditorControl,tab=await e.openDocument(page.uuid);await e.waitForDocumentReady(tab,10000);
 await eda.sch_SelectControl.clearSelected();return {board,page};`):
 {board:{uuid:'board',name:'PCB1',parentProjectUuid:'project'},page:{uuid:'s'}};
 const m={project:{uuid:board.parentProjectUuid},pcbs:[board],schematics:[page],exportedAt:'test'};
 const dir=path.join(root,'hackflows');fs.mkdirSync(dir);
 fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(m));
 fs.copyFileSync(path.join(__dirname,'../../viewer-prototype/exports/hackflows/pcb_1_PCB1_nets.json'),path.join(dir,'board_nets.json'));
 const app=express();app.use(express.json());require('../eda-bridge.js')(app,root);
 const server=app.listen(sid?18457:0,'127.0.0.1');await require('node:events').once(server,'listening');t.after(()=>server.close());
 const base='http://127.0.0.1:'+server.address().port+'/api/eda';
 const api=(await import('../workbench.mjs')).createEdaClient(m,base);
 async function tick(data={}){
   if(sid)return invoke(fs.readFileSync(path.join(__dirname,'../index.js'),'utf8')+'\nreturn await edaEsbuildExportName.syncOnce()');
   const response=await fetch(base+'/sync',{method:'POST',headers:{'X-Hackflows':'1','Content-Type':'application/json'},body:JSON.stringify({project:m.project.uuid,pcb:board.uuid,page:page.uuid,tab:'sch',source:'schematic',client:'test',ref:null,navigation:1,protocol:3,controls:1,circuit:1,pads:1,...data})});
   assert.equal(response.status,200);
 }
 const group=await api.circuit('RST');
 assert.deepEqual(group.refs,['C7','F2','J2','R4','TP4','U1']);
 assert.ok(group.pins.some(p=>p.ref==='U1' && p.pad==='7')&&group.tracks>0);
 await assert.rejects(api.circuit('invalid'),{status:422});
 await tick();
 assert.equal((await api.status()).source,'schematic');
 for(const [request,expected,data] of [
   [()=>api.highlightNet('RST'),'highlighted',{net:'RST',netApplied:'RST'}],
   [()=>api.unhighlightNet('RST'),'unhighlighted',{netApplied:'RST'}],
   [()=>api.selectComponents(group.refs),'selected',{refs:group.refs}],
   [()=>api.clearSelection(),'cleared',{}]
 ]){
   const {outcome}=await request();
   await tick({ack:outcome.id,ok:true,...data});
   const result=await api.status();assert.equal(result.outcome.state,expected,JSON.stringify(result));
   assert.equal(result.event?.net,data.net);
   assert.deepEqual(result.event?.refs,data.refs);
 }
});
