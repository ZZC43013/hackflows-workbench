const test=require('node:test'),assert=require('node:assert/strict');
const express=require('../../viewer-prototype/node_modules/express');
const fs=require('node:fs'),path=require('node:path');
const sid=process.env.HF_ISOLATED_SESSION;
test('v0.7 controls and selection feedback',async t=>{
 const root=fs.mkdtempSync(path.join(require('os').tmpdir(),'hf-controls-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=path.join(root,'probe.js');
 async function invoke(code){
   fs.writeFileSync(file,code);
   const {stdout}=await require('util').promisify(require('child_process').execFile)('lceda-pro.exe',
    ['invoke','--session',sid,'--code-file',file,'--args',JSON.stringify({hfNav:{client:'test',port:18457}})],{windowsHide:true});
   const result=JSON.parse(stdout);assert.ok(result.ok,stdout);return result.value;
 }
 const board=sid?await invoke('return (await eda.dmt_Pcb.getAllPcbsInfo())[0]'):{uuid:'board',parentProjectUuid:'project',name:'PCB1'};
 const manifest={project:{uuid:board.parentProjectUuid},pcbs:[board],exportedAt:'test'};
 const dir=path.join(root,'hackflows');fs.mkdirSync(dir);
 fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(manifest));
 fs.writeFileSync(path.join(dir,'test_nets.json'),JSON.stringify({pcbName:board.name,componentCount:2,components:[{designator:'U1',nets:['RST'],pins:[{padNumber:'7',net:'RST'}]},{designator:'U2'}]}));
 const app=express();app.use(express.json());require('../eda-bridge.js')(app,root);
 const server=app.listen(sid?18457:0,'127.0.0.1');await require('events').once(server,'listening');t.after(()=>server.close());
 const base='http://127.0.0.1:'+server.address().port+'/api/eda';
 const api=(await import('../workbench.mjs')).createEdaClient(manifest,base);
 const sync=async data=>(await fetch(base+'/sync',{method:'POST',headers:{'X-Hackflows':'1','Content-Type':'application/json'},body:JSON.stringify({client:'test',navigation:1,protocol:3,project:manifest.project.uuid,pcb:board.uuid,page:board.uuid,source:'pcb',tab:'a',controls:1,pads:1,ref:null,...data})})).json();
 const tick=()=>invoke(fs.readFileSync(path.join(__dirname,'../index.js'),'utf8')+'\nreturn await edaEsbuildExportName.syncOnce()');
 if(sid){
   await invoke(`const line=(await eda.pcb_PrimitiveLine.getAll()).find(l=>l.getState_Net()==='RST');
     if(!line)throw Error('Requires the Hackflows test PCB');
     await eda.pcb_SelectControl.clearSelected();
     return await eda.pcb_SelectControl.doSelectPrimitives([line.getState_PrimitiveId()]);`);
   await tick();
 }else{
   await sync({controls:0});await assert.rejects(api.highlightNet('RST'),{status:412});
   await sync({net:'RST'});
 }
 const initial=await api.status();
 assert.equal(initial.controls,1,JSON.stringify(initial));
 assert.equal(initial.event?.net,'RST');
 await assert.rejects(api.highlightNet('bad'),{status:422});
 await assert.rejects(api.selectComponents(['U1','U1']),{status:422});
 for(const [request,state] of [[()=>api.highlightNet('RST'),'highlighted'],[()=>api.unhighlightNet('RST'),'unhighlighted'],[()=>api.selectComponents(['U2','U1']),'selected']]){
   const {outcome}=await request();
   if(sid)await tick();else await sync({ack:outcome.id,ok:true,netApplied:outcome.net,refs:outcome.refs});
   const status=await api.status();
   assert.equal(status.outcome.state,state,JSON.stringify(status));assert.equal(status.outcome.zoomed,false);
 }
 assert.deepEqual((await api.status()).event.refs,['U1','U2']);
 await assert.rejects(api.selectPad('U1','99'),{status:422});
 const pad=await api.selectPad('U1',7);
 if(sid)await tick();else await sync({ack:pad.outcome.id,ok:true,ref:'U1',pad:'7',net:'RST'});
 const back=await api.status();
 assert.equal(back.outcome.state,'selected',JSON.stringify(back));
 assert.equal(back.event.pad,'7');assert.equal(back.event.net,'RST');
 const clear=await api.clearSelection();
 if(sid)await tick();else await sync({ack:clear.outcome.id,ok:true});
 assert.equal((await api.status()).outcome.state,'cleared');
 if(!sid){
   const {outcome}=await api.selectComponents(['U1','U2']);
   await sync({ack:outcome.id,ok:true,refs:['U1']});
   assert.equal((await api.status()).outcome.state,'failed');
   await api.highlightNet('RST');assert.equal((await sync({tab:'b'})).command,null);
 }
});
