import {readFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
const snapshot=JSON.parse(readFileSync(process.argv[2],'utf8'))
const tool={name:'read_evidence',description:'读取本次工作台派单时的只读证据快照，包含测点设计预期和确认记录。',inputSchema:{type:'object',properties:{},additionalProperties:false}}
tool.annotations={readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}
const trace={name:'trace_net',description:'按网络名查询当前工程所有连接的位号、型号、焊盘和测点。',annotations:tool.annotations,
  inputSchema:{type:'object',properties:{net:{type:'string'}},required:['net'],additionalProperties:false}}
const endpoint=process.argv[3]
const ui={name:'inspect_workbench',description:'读取工作台当前页面状态、表笔、控件和仪表数据。',annotations:tool.annotations,inputSchema:tool.inputSchema}
for await(const line of createInterface({input:process.stdin})){
  let request
  try{request=JSON.parse(line)}catch{continue}
  const {id,method,params}=request
  if(id===undefined)continue
  const reply={jsonrpc:'2.0',id}
  if(method==='initialize')reply.result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'hackflows',version:'1.0.0'}}
  else if(method==='ping')reply.result={}
  else if(method==='tools/list')reply.result={tools:endpoint?[tool,trace,ui]:[tool,trace]}
  else if(endpoint&&method==='tools/call'&&params.name===ui.name){
    try{
      const res=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:"inspect"}),signal:AbortSignal.timeout(30000)})
      if(!res.ok)throw Error('界面连接失效 '+res.status)
      const result=await res.json()
      reply.result={isError:!result.ok,content:[{type:'text',text:JSON.stringify(result)}]}
    }catch(e){reply.result={isError:true,content:[{type:'text',text:e.message}]}}
  }
  else if(method==='tools/call'&&params.name===trace.name&&typeof params.arguments?.net==='string'){
    const {net}=params.arguments
    const pins=snapshot.topology.parts.flatMap(([ref,part,pads])=>pads.filter(p=>p[1]===net).map(([pad])=>({ref,part,pad})))
    const points=snapshot.topology.points.filter(p=>p.net===net)
    reply.result={content:[{type:'text',text:JSON.stringify({net,pins,points})}]}
  }
  else if(method==='tools/call'&&params.name===tool.name&&!Object.keys(params.arguments||{}).length)
    reply.result={content:[{type:'text',text:JSON.stringify(snapshot)}]}
  else reply.error={code:-32601,message:'Unsupported request'}
  console.log(JSON.stringify(reply))
}
