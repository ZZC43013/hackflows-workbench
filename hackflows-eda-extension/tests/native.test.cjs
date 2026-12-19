const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const host=require('../debug-host.cjs'),project=require('../project.cjs');
const express=require('../../viewer-prototype/node_modules/express');
const source=path.join(__dirname,'../../viewer-prototype/exports/hackflows/pcb_1_PCB1_nets.json');
const sid=process.env.HF_ISOLATED_SESSION;
test('projective mapping and invalid calibration',()=>{
 const parts=[[0,0],[2,0],[2,2],[0,2]].map(([x,y],i)=>({ref:String(i),x,y}));
 const points=parts.map(({ref,x,y})=>({ref,u:x/(x+2),v:y/(x+2)}));
 const p=project(points,parts)({x:1,y:1});
 assert.ok(Math.abs(p.u-1/3)<1e-8&&Math.abs(p.v-1/3)<1e-8);
 assert.throws(()=>project(points.map(p=>({...p,v:0})),parts));
});
test('ignore wrong mode, expired and invalid readings',()=>{
 const data={ok:true,mode:'DC Voltage',unit:'mV',value:3300,timestamp:1};
 assert.equal(host.voltage(data,1000).volts,3.3);
 for(const bad of [{mode:'Diode'},{unit:'mA'},{ok:false},{value:Infinity},{timestamp:-5}])assert.equal(host.voltage({...data,...bad},1000),null);
});
test('scoped debug host, read-only meter, analysis, native overlays',{timeout:30000},async t=>{
 const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'hf-check-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dir=path.join(root,'active');fs.mkdirSync(dir);
 const file=path.join(root,'probe.js');
 async function invoke(code){
   fs.writeFileSync(file,code);
   const {stdout}=await require('node:util').promisify(require('node:child_process').execFile)('lceda-pro.exe',
     ['invoke','--session',sid,'--code-file',file,'--timeout','22000'],{windowsHide:true});
   const res=JSON.parse(stdout);assert.ok(res.ok,stdout);return res.value;
 }
 const c=sid?await invoke(`
 const b=(await eda.dmt_Pcb.getAllPcbsInfo())[0],p=(await eda.dmt_Schematic.getAllSchematicPagesInfo())[0];
 const tab=await eda.dmt_EditorControl.openDocument(p.uuid);await eda.dmt_EditorControl.waitForDocumentReady(tab,10000);
 return {project:b.parentProjectUuid,pcb:b.uuid,page:p.uuid,source:'schematic',tab,version:'1'}`):
 {project:'p',pcb:'b',page:'s',tab:'t',source:'schematic',version:'1'};
 fs.copyFileSync(source,path.join(dir,'nets.json'));
 fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify({project:{uuid:c.project},pcbs:[{uuid:c.pcb,name:'PCB1',netsJson:{name:'nets.json'}}],exportedAt:c.version}));
 const app=express();app.use(express.json({limit:'2mb'}));
 app.post('/api/auto',(req,res)=>res.json({version:'1'}));
 let stopped=0;
 host.install(app,root,{analyze:async input=>({summary:input.target.ref,suspects:[{ref:'R4',reason:'test'},{ref:'XX99',reason:'invalid'}]}),
 meter:()=>({stop(){stopped++},read:()=>({sample:{volts:3.3,mode:'DC Voltage',timestamp:Date.now()/1000}})})});
 const server=app.listen(0,'127.0.0.1');await require('node:events').once(server,'listening');t.after(()=>server.close());
 const base='http://127.0.0.1:'+server.address().port;
 const post=(op,p={},headers={})=>fetch(base+'/api/debug/'+op,{method:'POST',headers:{'X-Hackflows':'1','Content-Type':'application/json',...headers},body:JSON.stringify({...c,...p})});
 assert.equal((await post('board',{version:'2'})).status,409);
 assert.equal((await post('board',{}, {Origin:'https://example.org'})).status,403);
 assert.equal((await (await post('board')).json()).components.length,69);
 assert.equal((await (await post('analyze',{ref:'U1'})).json()).suspects.length,1);
 const args={token:'scope-1234',net:'RST'};
 assert.equal((await (await post('meter',{...args,action:'start'})).json()).sample.volts,3.3);
 assert.equal((await post('meter',{...args,net:'G'})).status,409);
 await post('meter',{...args,action:'stop'});assert.equal(stopped,1);
 assert.equal((await post('frame',{image:'bad'})).status,422);
 const {publishCameraFrame}=await import('../workbench.mjs');
 const points=[['U1',.5,.4],['U2',.34,.16],['U3',.24,.43],['U4',.24,.30]].map(([ref,u,v])=>({ref,u,v}));
 const manifest={project:{uuid:c.project},pcbs:[{uuid:c.pcb}],exportedAt:c.version};
 const image='data:image/jpeg;base64,/9j/2Q==';
 await publishCameraFrame(manifest,image,points,base+'/api/debug');
 assert.deepEqual((await (await post('camera')).json()).frame.points,points);
 assert.equal((await post('camera',{pcb:'wrong'})).status,409);
 if(!sid)return;
 const result=await invoke(`
 const messages=[],marks=[],ctx=${JSON.stringify(c)},base=${JSON.stringify(base)};
 const e={sch_SelectControl:eda.sch_SelectControl,sch_PrimitiveComponent:eda.sch_PrimitiveComponent,
 sys_ClientUrl:{request:(url,...args)=>eda.sys_ClientUrl.request(url.replace('http://127.0.0.1:18459',base),...args)},
 sys_MessageBus:{publish:(k,d)=>messages.push(d)},
 dmt_EditorControl:{generateIndicatorMarkers:async (...args)=>{const ok=await eda.dmt_EditorControl.generateIndicatorMarkers(...args);marks.push([ok,args[0].length]);return ok},
 removeIndicatorMarkers:t=>eda.dmt_EditorControl.removeIndicatorMarkers(t)}};
 const tools=(${require('../native.cjs')})(e,async()=>ctx);
 const comp=(await eda.sch_PrimitiveComponent.getAll()).find(x=>x.getState_Designator()==='U1');
 const wire=(await eda.sch_PrimitiveWire.getAll()).find(x=>x.getState_Net()==='RST');
 const sel=eda.sch_SelectControl;
 await sel.clearSelected();await sel.doSelectPrimitives([comp.getState_PrimitiveId()]);
 await tools.debugAction('analyze');await tools.debugAction('mark');await tools.debugAction('clear');
 await sel.clearSelected();await sel.doSelectPrimitives([wire.getState_PrimitiveId()]);
 await tools.debugAction('measure');await tools.debugAction('stop');await sel.clearSelected();
 return {marks,readings:messages.map(m=>m.reading).filter(Boolean)};`);
 assert.equal(result.marks.length,2,JSON.stringify(result));
 assert.deepEqual(result.marks[0],[true,1]);assert.ok(result.marks[1][0]&&result.marks[1][1]>8);
 assert.ok(result.readings.some(r=>r.includes('3.300V')));
});
