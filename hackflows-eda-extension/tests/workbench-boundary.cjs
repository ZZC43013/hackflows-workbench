const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const path=require('node:path'),fs=require('node:fs');
const express=require('../../viewer-prototype/node_modules/express');
const Zip=require('../../viewer-prototype/node_modules/adm-zip');
test('installed extension only launches the workbench and synchronizes selections',async()=>{
 const z=new Zip(path.join(__dirname,'../Hackflows-Bridge.eext'));
 assert.deepEqual(z.getEntries().map(e=>e.entryName).sort(),['dist/index.js','extension.json']);
 const calls=[],opened=[];
 const eda={sys_Window:{open:url=>opened.push(url)},sys_ClientUrl:{request:async(url,method,body)=>{
   calls.push({url,body:JSON.parse(body)});return {ok:true,json:async()=>({message:'ready',command:null})};
 }},dmt_SelectControl:{getCurrentDocumentInfo:async()=>({documentType:3,uuid:'board',parentProjectUuid:'project',tabId:'t'})},
 pcb_SelectControl:{getAllSelectedPrimitives:async()=>[{getState_Designator:()=> 'U1'}]}};
 const api=vm.runInNewContext(z.readAsText('dist/index.js')+';edaEsbuildExportName',{eda});
 for(const groups of Object.values(JSON.parse(z.readAsText('extension.json')).headerMenus)){
   assert.deepEqual(groups[0].menuItems.map(i=>i.registerFn),['launch','start','stop','status']);
 }
 await api.launch();await api.syncOnce();
 assert.deepEqual(opened,['http://127.0.0.1:3488/live/']);
 assert.deepEqual(calls.map(c=>c.url),['http://127.0.0.1:3488/api/auto','http://127.0.0.1:18456/api/eda/sync']);
 assert.equal(calls[1].body.ref,'U1');
});
test('only explicit workbench actions reach the host Agent and ordinary analysis has no suspects',async t=>{
 const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'hf-boundary-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dir=path.join(root,'active');fs.mkdirSync(dir);
 fs.copyFileSync(path.join(__dirname,'../../viewer-prototype/exports/hackflows/pcb_1_PCB1_nets.json'),path.join(dir,'nets.json'));
 fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify({project:{uuid:'p'},pcbs:[{uuid:'b',name:'PCB1',netsJson:{name:'nets.json'}}],exportedAt:'v'}));
 const app=express();app.use(express.json());require('../debug-host.cjs').install(app,root);
 let received;
 app.post(['/voice/:route','/api/agent'],(req,res)=>{received=req.body;res.json({reply:'说明',suspects:[{ref:'U2'}]})});
 const server=app.listen(0,'127.0.0.1');await require('node:events').once(server,'listening');t.after(()=>server.close());
 const base='http://127.0.0.1:'+server.address().port;
 const post=(data,origin=base)=>fetch(base+'/api/debug/analyze',{method:'POST',headers:{Origin:origin,'X-Hackflows':'1','Content-Type':'application/json'},body:JSON.stringify({project:'p',pcb:'b',version:'v',ref:'U1',...data})});
 assert.equal((await post({version:'wrong'})).status,409);
 assert.equal((await post({},'https://example.org')).status,403);
 assert.equal(received,undefined);
 const result=await post({});assert.deepEqual(await result.json(),{summary:'说明',suspects:[]});
 assert.equal(received.context.target.ref,'U1');assert.ok(received.context.neighbors.length);
});
