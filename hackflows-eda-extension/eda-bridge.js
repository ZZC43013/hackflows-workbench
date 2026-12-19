const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

module.exports = function install(app, root, now = Date.now, folder='hackflows') {
  let session, stamp;
  const streams=new Set();
  if(app.locals)app.locals.hasEdaViewers=()=>streams.size>0;
  const wake=()=>{for(const r of streams)r.write('data: update\n\n')};
  app.get('/api/eda/events',(req,res)=>{
    if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||
       !['localhost','127.0.0.1'].includes(req.hostname)||
       (req.get('origin') && req.get('origin')!=='http://'+req.get('host')))return res.sendStatus(403);
    res.set({'Content-Type':'text/event-stream','Cache-Control':'no-store'});
    res.write('data: ready\n\n');streams.add(res);
    res.on('close',()=>streams.delete(res));
  });
  function snapshot() {
    const dir = path.join(root, folder);
    const file = path.join(dir, 'manifest.json');
    const name = fs.readdirSync(dir).find(f=>f.endsWith('_nets.json')); const nets=path.join(dir,name);
    const key = [file,nets].map(f=>fs.statSync(f).mtimeMs).join('/');
    if (stamp !== key) {
      const m = JSON.parse(fs.readFileSync(file,'utf8'));
      const n = JSON.parse(fs.readFileSync(nets,'utf8'));
      const refs = new Set(n.components.map(c=>c.designator));
      if (!m.project.uuid || m.pcbs.length!==1 || !m.pcbs[0].uuid ||
          m.pcbs[0].name!==n.pcbName || !refs.size || refs.size!==n.components.length ||
          n.componentCount!==refs.size || !m.exportedAt) throw Error('snapshot');
      const networks=new Set([...n.components.flatMap(c=>c.nets||[]),...(n.tracks||[]).map(x=>x.net),...(n.vias||[]).map(x=>x.net)]
        .filter(x=>typeof x==='string' && x.trim()));
      const circuits=new Map();
      const circuit=net=>{
        if(!circuits.has(net))circuits.set(net,{net,refs:new Set(),pins:[],tracks:0,vias:0});
        return circuits.get(net);
      };
      for(const c of n.components){
        for(const net of c.nets||[])if(net)circuit(net).refs.add(c.designator);
        for(const pin of c.pins||[])if(pin.net){
          networks.add(pin.net);
          const entry=circuit(pin.net);
          entry.refs.add(c.designator);
          entry.pins.push({ref:c.designator,pad:String(pin.padNumber),x:pin.x,y:pin.y,layer:pin.layer});
        }
      }
      for(const type of ['tracks','vias'])for(const item of n[type]||[])if(item.net)circuit(item.net)[type]++;
      const pads=new Map();
      for(const c of n.components)for(const pin of c.pins||[]){
        const id=JSON.stringify([c.designator,String(pin.padNumber)]);
        pads.set(id,pads.has(id)?undefined:(pin.net||null));
      }
      session = {circuits,pads,networks,project:m.project.uuid, pcb:m.pcbs[0].uuid, version:m.exportedAt,
        pages:new Set((m.schematics||[]).map(p=>p.uuid)),refs, seen:-Infinity, event:null, command:null, result:null};
      stamp = key;
    }
    return session;
  }
  function handle(req,res){
    res.set('Cache-Control','no-store');
    if (!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
        !['localhost','127.0.0.1'].includes(req.hostname) ||
        req.get('X-Hackflows')!=='1' || !req.is('application/json') ||
        (req.get('origin') && req.get('origin')!=='http://'+req.get('host'))) return res.sendStatus(403);
    return processBody(req.params.op,req.body,res);
  }
  function processBody(op,b,res){
    let s;
    try { s=snapshot(); } catch {
      if(folder==='active' && op==='sync' && b?.client){
        return res.json({standby:true,waiting:true,command:null});
      }
      return res.status(503).json({error:'快照尚未就绪，请查看工作台导入进度'});
    }
    const t=now();
    if (!b || typeof b!=="object" || Array.isArray(b)) return res.sendStatus(400);
    if (b.project!==s.project || b.pcb!==s.pcb || (op!=='sync' && b.version!==s.version)) return res.sendStatus(409);
    if(op==='circuit'){
      const group=s.circuits.get(b.net);
      if(!group)return res.sendStatus(422);
      return res.json({apiVersion:1,...group,refs:[...group.refs].sort()});
    }
    const online=t-s.seen<4500 || !!(s.command?.sent && s.command.target!=='current' && t<s.command.expires);
    if (!online) { s.outcome=null; s.event=null; s.last=null; s.command=null; s.result=null; }
    if (s.command && t>=s.command.expires) { s.outcome={id:s.command.id,ref:s.command.ref,state:'timeout'}; s.command=null; s.result='定位超时'; }
    if (op==='sync') {
      if(b.client?.startsWith?.('watch-') && app.locals?.hfWatching && !app.locals.hfWatching())return res.sendStatus(409);
      if(folder==='active' && (b.protocol!==3 || b.navigation!==1))return res.json({standby:true,command:null});
      if(b.source==='schematic' && !s.pages.has(b.page))return res.sendStatus(409);
      if (b.ref!==null && !s.refs.has(b.ref)){
        if(b.navigation===1)b.ref=null;
        else return res.sendStatus(422);
      }
      if(typeof b.client!=='string'||!b.client||b.client.length>100) return res.sendStatus(400);
      if(online && s.client!==b.client) {
        if(b.protocol===3 && s.client?.startsWith('watch-') && !b.client.startsWith('watch-')) {
          s.client=b.client;
        } else if(b.protocol===3 && b.client.startsWith('watch-'))return res.json({command:null,standby:true});
        else {
        if(typeof b.tab==='string' && b.tab && b.tab===s.tab) {
          s.duplicateSeen=t;
          return res.json({command:null,standby:true});
        }
        return res.sendStatus(423);
        }
      }
      const matched=s.command && b.ack===s.command.id && s.client===b.client;
      const crossing=matched && s.command.target!=='current';
      if(s.command && (s.command.tab!==b.tab || (s.command.action && (b.controls!==1 || b.page!==s.page || b.source!==s.source || b.client!==s.command.owner))) && !crossing){
        s.outcome={id:s.command.id,ref:s.command.ref,state:'failed'};s.command=null;s.result='活动页面已变化';
      }
      s.navigation=b.navigation===1;s.tab=b.tab;
      s.client=b.client;
      s.seen=t;
      if(app.locals)app.locals.lastEdaSync=t;
      s.controls=b.controls===1 && s.navigation && !!b.tab &&
        (b.source==='pcb'?b.page===s.pcb:b.source==='schematic' && s.pages.has(b.page));
      const refs=s.controls && !b.ref && Array.isArray(b.refs) && b.refs.length>=2 && b.refs.length<=64 &&
        new Set(b.refs).size===b.refs.length && b.refs.every(r=>s.refs.has(r))?b.refs.sort():undefined;
      s.circuit=s.controls && b.circuit===1;
      s.padSupport=s.controls && b.pads===1;
      const pad=s.padSupport && b.source==='pcb' && b.ref && typeof b.pad==='string' &&
        s.pads.get(JSON.stringify([b.ref,b.pad]))===(b.net||null)?b.pad:undefined;
      const net=s.controls && (!b.ref||pad) && !refs && (b.source==='pcb'||s.circuit) && s.networks.has(b.net)?b.net:undefined;
      const key=JSON.stringify([b.ref,refs,net,pad,b.source,b.page]);
      if (key!==s.last) {
        s.page=b.page;s.source=b.source;queueMicrotask(wake);
        s.last=key;
        s.event=b.ref||refs||net ? {id:randomUUID(),ref:b.ref,refs,net,pad,source:b.source,page:b.page} : null;
      }
      if(s.padSupport && b.source==='pcb' && b.ack && b.ack!==s.lastNetAck){
        if(b.removedNet && b.removedNet===s.activeHighlight)s.activeHighlight=null;
        if(b.ok && s.networks.has(b.netApplied)){
          if(b.netAction==='highlight')s.activeHighlight=b.netApplied;
          if(b.netAction==='unhighlight' && s.activeHighlight===b.netApplied)s.activeHighlight=null;
        }
        s.lastNetAck=b.ack;
        if(b.netAction||b.removedNet)queueMicrotask(wake);
      }
      if(s.command && b.ack===s.command.id) {
        const c=s.command;
        const success=b.ok===true && (c.action==='multi'?JSON.stringify(refs)===JSON.stringify(c.refs):
          c.action==='clear'?!s.event:c.action==='pad'?pad===c.pad && b.ref===c.ref && (net||null)===c.net:
          c.action?b.netApplied===c.net && (b.source==='pcb'||(c.action==='highlight'?net===c.net:!s.event)):!pad && b.ref===c.ref && (c.target==='current'||c.target===b.source));
        const state=c.action==='clear'?'cleared':c.action==='highlight'?'highlighted':c.action==='unhighlight'?'unhighlighted':'selected';
        s.outcome={...s.outcome,state:success?state:'failed',reason:success?undefined:String(b.reason||'执行失败').slice(0,64),zoomed:success && b.zoomed===true};
        queueMicrotask(wake);s.result=success?(c.action?state+' '+(c.net||c.refs?.join(', ')||c.ref||''):'已定位 '+c.ref):s.outcome.reason;
        s.command=null;
      }
      if(s.command)s.command.sent=true; return res.json({command:s.command});
    }
    if (op==='locate') {
      if (!online || s.command) return res.sendStatus(409);
      if(b.action!==undefined){
        if(!s.controls)return res.sendStatus(412);
        const action=b.action;
        if(!['multi','highlight','unhighlight','pad','clear'].includes(action) || (b.target??'current')!=='current'||(b.view??'keep')!=='keep')return res.sendStatus(400);
        let args={};
        if(action==='pad'||action==='clear'){
          if(!s.padSupport)return res.sendStatus(412);
          if(action==='pad'){
            const net=s.pads.get(JSON.stringify([b.ref,b.pad]));
            if(s.source!=='pcb'||!s.refs.has(b.ref)||!b.pad||net===undefined)return res.sendStatus(422);
            args={ref:b.ref,pad:b.pad,net};
          }
        }else if(action==='multi'){
          if(!Array.isArray(b.refs)||b.refs.length<2||b.refs.length>64||new Set(b.refs).size!==b.refs.length||!b.refs.every(r=>s.refs.has(r)))return res.sendStatus(422);
        }else if((s.source!=='pcb'&&!s.circuit)||!s.networks.has(b.net))return res.sendStatus(422);
        if(action==='multi')args={refs:b.refs.sort()};
        else if(action.endsWith('highlight'))args={net:b.net};
        s.outcome={id:randomUUID(),action,...args,state:'pending'};
        s.command={id:s.outcome.id,action,...args,owner:s.client,target:'current',view:'keep',tab:s.tab,expires:t+4000};
        s.result='执行中';
      }else{
      if (!s.refs.has(b.ref)) return res.sendStatus(422);
      const target=b.target??'current',view=b.view??'auto';
      if(!['current','pcb','schematic'].includes(target)||!['auto','keep','detail'].includes(view))return res.sendStatus(400);
      if(!s.navigation && (target!=='current'||view!=='auto'))return res.sendStatus(412);
      if(target==='schematic' && !s.pages.size)return res.sendStatus(422);
      s.command={id:randomUUID(),ref:b.ref,tab:s.tab,target,view,pages:target==='schematic'?[...s.pages]:[],expires:t+(target==='current'?4000:30000)};
      s.outcome={id:s.command.id,ref:b.ref,state:'pending'}; s.result='定位中';
      }
      if(s.padSupport && s.source==='pcb' && s.activeHighlight && b.action!=='unhighlight' &&
         !(b.action==='highlight' && b.net===s.activeHighlight))s.command.previousNet=s.activeHighlight;
    } else if(op!=='status') return res.sendStatus(404);
    return res.json({apiVersion:1,circuit:online && s.circuit?1:0,highlight:s.source==='pcb'?s.activeHighlight||null:null,pads:online && s.padSupport?1:0,controls:online && s.controls?1:0,source:s.source,page:s.page,standby:online && t-s.duplicateSeen<4500,outcome:s.outcome||null,online,event:s.event,result:s.result,pending:!!s.command});
  }
  app.post('/api/eda/:op',handle);
  return body=>{
    let code=200;
    return processBody('sync',body,{
      status(n){code=n;return this},sendStatus:n=>({code:n}),json:data=>({code,data})
    });
  };
};
