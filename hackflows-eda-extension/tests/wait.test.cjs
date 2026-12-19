const test=require('node:test'),assert=require('node:assert/strict');
const express=require('../../viewer-prototype/node_modules/express');
const fs=require('node:fs'),path=require('node:path');
test('cold start waits and then accepts only the matching board',async t=>{
 const root=fs.mkdtempSync(path.join(require('os').tmpdir(),'hf-wait-'));
 const app=express();app.use(express.json());require('../eda-bridge.js')(app,root,Date.now,'active');
 const server=app.listen(0,'127.0.0.1');await require('events').once(server,'listening');t.after(()=>server.close());
 const send=(pcb='board')=>fetch('http://127.0.0.1:'+server.address().port+'/api/eda/sync',{method:'POST',headers:{'X-Hackflows':'1','Content-Type':'application/json'},body:JSON.stringify({project:'project',pcb,client:'test',navigation:1,protocol:3,ref:'C1'})});
 const first=await send();assert.equal(first.status,200);assert.equal((await first.json()).waiting,true);
 const dir=path.join(root,'active');fs.mkdirSync(dir);
 fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify({project:{uuid:'project'},pcbs:[{uuid:'board',name:'example'}],exportedAt:'version'}));
 fs.writeFileSync(path.join(dir,'test_nets.json'),JSON.stringify({pcbName:'example',componentCount:1,components:[{designator:'C1'}]}));
 assert.equal((await send('other')).status,409);
 assert.deepEqual(await (await send()).json(),{command:null});
});
