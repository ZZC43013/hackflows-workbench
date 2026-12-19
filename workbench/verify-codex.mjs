import express from '../viewer-prototype/node_modules/express/index.js'
import {readBundle} from '../workbench-3d/demo/server.mjs'
import {attachVoice} from './server.mjs'
import assert from 'node:assert/strict'
const app=express(),b=readBundle('hackflows')
app.use(express.json())
const db=attachVoice(app,()=>b,true)
const server=app.listen(0,'127.0.0.1')
await new Promise(resolve=>server.once('listening',resolve))
const origin='http://127.0.0.1:'+server.address().port
async function post(route,data){
  const res=await fetch(origin+'/voice/'+route,{method:'POST',headers:{origin,'Content-Type':'application/json','X-Hackflows':'1'},body:JSON.stringify(data)})
  const result=await res.json()
  if(!res.ok)throw Error(result.error)
  return result
}
try{
  const {id:sid}=await post('start',{version:b.manifest.exportedAt})
  const now=Date.now()
  await post('events',{sid,events:[{kind:'measurement',ref:'TP4',source:'mock',key:'test',selectedAt:now-500,confirmedAt:now,data:{ok:true,value:0.027,unit:'V',timestamp:now/1000}}]})
  let thread
  const marker='HF'+Math.floor(Math.random()*1000000)
  for(const mode of (process.argv.includes('--mcp')?['MCP']:['JSON','MCP'])){
    const time=Date.now()
    const r=await post('agent',{sid,command:(mode==='JSON'?'本次调试工单编号为'+marker+'，，请记住供后续查询，本轮不要输出编号。':(thread?'reply 必须以第一轮用户提供的调试工单编号开头，从本线程上一轮的 command 中查找。':'')+'使用 trace_net 工具查同网全部引脚，列出同网芯片脚。')+'通过'+mode+'分析 TP4，报告模拟电压原值（V）、网络名、设计预期及偏差方向，不执行操作。',context:{selected:'TP4'}})
    console.log(mode,Date.now()-time,r)
    assert.equal(r.action,'none')
    for(const re of [/0\.027/,/RST/i,/3\.3/,/低|小于/,/模拟/])assert.match(r.reply,re)
    if(mode==='MCP'){
      for(const tool of ['read_evidence','trace_net'])assert(r.tools.includes(tool))
      if(thread){assert.equal(r.thread,thread);assert(r.resumed);assert(r.reply.includes(marker))}
    }else{assert(!r.reply.includes(marker));thread=r.thread}
    assert(db.read(sid).some(e=>e.kind==='analysis'&&e.data.thread===r.thread))
  }
}finally{server.close();db.close()}

