const test=require('node:test'),assert=require('node:assert/strict');
const express=require('../../viewer-prototype/node_modules/express');
const root=require('path').resolve(__dirname,'../../viewer-prototype/exports');
const manifest=require(root+'/hackflows/manifest.json');
test('dual-port integration and contract',async t=>{
 const app=express();app.use(express.json());
 const side=require('../attach.cjs')(app,express,root,0);
 const host=app.listen(0,'127.0.0.1');
 t.after(()=>{side.close();host.close()});
 await Promise.all([host,side].map(s=>s.listening?null:require('node:events').once(s,'listening')));
 const {createEdaClient}=await import('../workbench.mjs');
 const client=createEdaClient(manifest,'http://127.0.0.1:'+host.address().port+'/api/eda');
 const sync=(data={},headers={})=>fetch('http://127.0.0.1:'+side.address().port+'/api/eda/sync',{method:'POST',headers:{'Content-Type':'application/json','X-Hackflows':'1',...headers},body:JSON.stringify({project:manifest.project.uuid,pcb:manifest.pcbs[0].uuid,client:'one',ref:'TP4',...data})});
 await assert.rejects(client.locate('TP4'),{status:409});
 assert.equal((await sync({},{Origin:'https://example.org'})).status,403);
 assert.equal((await sync({pcb:'other'})).status,409);
 assert.equal((await sync()).status,200);
 assert.equal((await sync({client:'two'})).status,423);
 const first=(await client.status()).event;
 assert.equal(first.ref,'TP4');
 await sync();assert.deepEqual((await client.status()).event,first);
 await assert.rejects(client.locate('NO_SUCH_PART'),{status:422});
 const {outcome}=await client.locate('U1');
 await assert.rejects(client.locate('U2'),{status:409});
 const cmd=(await (await sync({ack:'old',ok:true})).json()).command;
 assert.equal(cmd.id,outcome.id);
 await sync({ack:cmd.id,ok:true});
 assert.equal((await client.status()).outcome.state,'failed');
 const next=await client.locate('U1');
 await sync({ack:next.outcome.id,ok:true,ref:'U1',zoomed:true});
 assert.equal((await client.status()).outcome.state,'selected');
 await new Promise((resolve,reject)=>{
   const stop=client.watch((s,ref)=>{stop();if(ref==='U1')resolve();else reject(Error('watch'))},reject);
 });
});

