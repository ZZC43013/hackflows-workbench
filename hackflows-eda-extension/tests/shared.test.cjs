const test=require('node:test'),assert=require('node:assert/strict');
const express=require('../../viewer-prototype/node_modules/express');
const root=require('path').resolve(__dirname,'../../viewer-prototype/exports');
const m=require(root+'/hackflows/manifest.json');
const once=(server,name)=>new Promise(resolve=>server.once(name,resolve));
test('shared EDA selection, serialized writes and failover',{timeout:6500},async t=>{
 const {createEdaClient}=await import('../workbench.mjs');
 async function start(port){
   const app=express();app.use(express.json());
   const side=require('../attach.cjs')(app,express,root,port);
   const ui=app.listen(0,'127.0.0.1');
   t.after(()=>{side.close();ui.close()});
   await Promise.all([once(side,port?'joined':'listening'),once(ui,'listening')]);
   return {side,api:createEdaClient(m,'http://127.0.0.1:'+ui.address().port+'/api/eda')};
 }
 const a=await start(0),port=a.side.address().port,b=await start(port);
 const sync=async (data={})=>{
   const r=await fetch('http://127.0.0.1:'+port+'/api/eda/sync',{method:'POST',headers:{'Content-Type':'application/json','X-Hackflows':'1'},body:JSON.stringify({project:m.project.uuid,pcb:m.pcbs[0].uuid,tab:'t',client:'eda',ref:'TP4',...data})});
   assert.equal(r.status,200);return (await r.json()).command;
 };
 const worker=async(id,op='worker')=>{
   const r=await fetch('http://127.0.0.1:'+port+'/api/eda/'+op,{method:'POST',headers:{'X-Hackflows':'1','Content-Type':'application/json'},body:JSON.stringify({client:'watch-test',worker:id})});
   return r.json();
 };
 assert.equal((await worker('a')).granted,true);
 assert.equal((await worker('b')).granted,false);
 assert.equal((await worker('b','sync')).standby,true);
 assert.deepEqual((await b.api.circuit('RST')).refs,['C7','F2','J2','R4','TP4','U1']);
 await sync();
 for(const w of [a,b])assert.equal((await w.api.status()).event.ref,'TP4');
 await Promise.all([a.api.locate('U1'),b.api.locate('U2')]);
 const first=await sync();
 assert.equal((await sync()).id,first.id);
 const next=await sync({ack:first.id,ok:true,ref:first.ref});
 assert.notEqual(first.ref,next.ref);
 assert.equal(await sync({ack:next.id,ok:true,ref:next.ref}),null);
 for(const w of [a,b])assert.equal((await w.api.status()).outcome.state,'selected');
 const takeover=once(b.side,'listening');a.side.close();await takeover;
 await sync({ref:'U2'});assert.equal((await b.api.status()).event.ref,'U2');
});
