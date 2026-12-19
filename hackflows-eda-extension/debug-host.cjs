// Compatibility middleware for workbench-3d/merged-server.mjs only.
// Never mounted by the extension or standalone previews.
const fs=require('node:fs'),path=require('node:path');
function install(app,root){
 const folder=path.join(root,'active');
 let cache;
 function board(b){
   const file=path.join(folder,'manifest.json'),stat=fs.statSync(file);
   if(!cache||cache.time!==stat.mtimeMs){
     const m=JSON.parse(fs.readFileSync(file,'utf8')),pcb=m.pcbs[0];
     if(m.pcbs.length!==1)throw Error('需要单板快照');
     const name=pcb.netsJson?.name||fs.readdirSync(folder).find(f=>f.endsWith('_nets.json'));
     const n=JSON.parse(fs.readFileSync(path.join(folder,path.basename(name)),'utf8'));
     if(n.pcbName!==pcb.name||n.components.length!==n.componentCount||new Set(n.components.map(c=>c.designator)).size!==n.componentCount)throw Error('网表与工程不匹配');
     cache={time:stat.mtimeMs,project:m.project.uuid,pcb:pcb.uuid,version:m.exportedAt,components:n.components};
   }
   if(!b.project||b.project!==cache.project||b.pcb!==cache.pcb||b.version!==cache.version)throw Error('当前工程、PCB 或版本已变化');
   return cache;
 }
 app.post('/api/debug/:op',(req,res,next)=>{
   res.set('Cache-Control','no-store');
   if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||!['localhost','127.0.0.1'].includes(req.hostname)||req.get('X-Hackflows')!=='1'||!req.is('application/json')||(req.get('origin')&&req.get('origin')!=='http://'+req.get('host')))return res.sendStatus(403);
   const b=req.body||{},op=req.params.op;
   let data;
   try{data=board(b)}catch{return res.status(409).json({error:'快照不匹配，请先打开对应工程的工作台'})}
   if(op==='board')return res.json({components:data.components.map(({designator})=>({ref:designator}))});
   if(op!=='analyze')return res.sendStatus(404);
   const target=data.components.find(c=>c.designator===b.ref);
   if(!target)return res.sendStatus(422);
   if(req.get('origin')!=='http://'+req.get('host'))return res.sendStatus(403);
   const neighbors=data.components.filter(c=>c!==target&&c.nets.some(net=>target.nets.includes(net))).slice(0,128)
     .map(c=>({ref:c.designator,name:c.name,nets:c.nets.filter(n=>target.nets.includes(n))}));
   // Adapt the older workbench button to its own Agent route, in the same request.
   req.url='/api/agent';
   req.body={command:'说明所选器件的功能、引脚、电路原理和关联器件。仅解释设计，信息不足请注明，不做故障判断或执行操作。',
     context:{target:{ref:b.ref,name:target.name,pins:target.pins.map(({padNumber,net})=>({padNumber,net}))},neighbors}};
   const json=res.json.bind(res);
   res.json=result=>{
     if(res.statusCode>=400)return json(result);
     try{if(board(b)!==data)throw Error()}catch{res.status(409);return json({error:'工程已切换，请重新选择器件'})}
     if(typeof result?.reply!=='string'){res.status(502);return json({error:'工作台未返回器件说明'})}
     return json({summary:result.reply,suspects:[]});
   };
   next();
 });
}
module.exports={install};
