const test=require('node:test'),assert=require('node:assert/strict');
const express=require('../../viewer-prototype/node_modules/express');
test('same tab standby, separate tab lock, expiry takeover',async t=>{
 const app=express(); app.use(express.json());
 const root=require('path').resolve(__dirname,'../../viewer-prototype/exports');
 const m=require(root+'/hackflows/manifest.json');
 let time=10000;
 require('../eda-bridge')(app,root,()=>time);
 const server=app.listen(0,'127.0.0.1'); t.after(()=>server.close());
 await require('node:events').once(server,'listening');
 const post=(op,client,tab)=>fetch('http://127.0.0.1:'+server.address().port+'/api/eda/'+op,{method:'POST',headers:{'Content-Type':'application/json','X-Hackflows':'1'},body:JSON.stringify({project:m.project.uuid,pcb:m.pcbs[0].uuid,version:m.exportedAt,ref:'TP4',client,tab})});
 await post('sync','a','tab');
 await post('locate');
 assert.deepEqual(await (await post('sync','b','tab')).json(),{command:null,standby:true});
 assert.equal((await post('sync','b','other')).status,423);
 assert.equal((await (await post('sync','a','tab')).json()).command.ref,'TP4');
 time+=4600;
 assert.deepEqual(await (await post('sync','b','tab')).json(),{command:null});
});


