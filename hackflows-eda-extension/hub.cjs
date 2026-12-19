const http=require('node:http');
const host='127.0.0.1', protocol='hf-bridge-v1', route='/api/eda/peer';
function channel(socket,head,receive){
  let buffer='';
  socket.on('error',()=>socket.destroy());
  socket.setNoDelay(true);
  const decoder=new (require('node:string_decoder').StringDecoder)('utf8');
  socket.on('data',chunk=>{
    buffer+=decoder.write(chunk);
    if(buffer.length>262144)return socket.destroy();
    let n;
    while((n=buffer.indexOf('\n'))>=0){
      const line=buffer.slice(0,n);buffer=buffer.slice(n+1);
      try{receive(JSON.parse(line))}catch{socket.destroy();return}
    }
  });
  if(head.length)socket.unshift(head);
}
module.exports=function hub(express,local,port){
  const app=express(), peers=new Set(), server=http.createServer(app);
  let stopped=false,timer,upstream,request,seq=0,lease,turn=0;
  app.use(express.json({limit:'8kb'}));
  server.on('upgrade',(req,socket,head)=>{
    if(socket.remoteAddress!==host||req.url!==route||req.headers.origin||
       req.headers.host!==host+':'+server.address().port||req.headers.upgrade!==protocol||
       req.headers['x-hackflows']!=='1')return socket.destroy();
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: '+protocol+'\r\n\r\n');
    const pending=new Map();
    const peer={socket,ask:body=>new Promise(resolve=>{
      const id=++seq;
      const timeout=setTimeout(()=>{pending.delete(id);resolve(null)},250);
      pending.set(id,value=>{clearTimeout(timeout);resolve(value)});
      socket.write(JSON.stringify({id,body})+'\n');
    })};
    peers.add(peer);
    socket.on('close',()=>{peers.delete(peer);for(const done of pending.values())done(null)});
    channel(socket,head,({id,value})=>{pending.get(id)?.(value);pending.delete(id)});
  });
  // One fast CLI loop per EDA session, independent of the number of viewers.
  const workers=new Map();
  app.post(['/api/eda/sync','/api/eda/worker'],async(req,res)=>{
    if(req.socket.remoteAddress!==host||!['localhost',host].includes(req.hostname)||
       req.get('X-Hackflows')!=='1'||!req.is('application/json')||
       (req.get('origin')&&req.get('origin')!=='http://'+req.get('host')))return res.sendStatus(403);
    const b=req.body;
    if(!b||typeof b!=='object'||Array.isArray(b))return res.sendStatus(400);
    const ticket=req.path==='/api/eda/worker';
    if(ticket||b.worker){
      if(typeof b.client!=='string'||!b.client.startsWith('watch-')||b.client.length>100||
         typeof b.worker!=='string'||!b.worker||b.worker.length>80)return res.sendStatus(400);
      const now=Date.now();
      for(const [id,owner] of workers)if(owner.until<=now)workers.delete(id);
      const current=workers.get(b.client);
      if(current && current.id!==b.worker)return res.json(ticket?{granted:false}:{standby:true,command:null});
      if(!ticket && !current)return res.json({standby:true,command:null});
      workers.set(b.client,{id:b.worker,until:now+4200});
      if(ticket)return res.json({granted:true,paced:true});
    }
    const replies=[local(b),...await Promise.all([...peers].map(p=>p.ask(b)))].filter(Boolean);
    const active=replies.filter(r=>r.code===200&&!r.data?.standby);
    if(!active.length){
      const standby=replies.find(r=>r.data?.standby);
      if(standby)return res.json(standby.data);
      return res.sendStatus(replies.some(r=>r.code===423)?423:replies[0]?.code||503);
    }
    if(lease && (Date.now()>=lease.expires || (lease.client===b.client && b.ack===lease.id)))lease=null;
    const commands=active.map(r=>r.data?.command).filter(c=>c && c.expires>Date.now());
    let command=null;
    if(lease){
      if(lease.client===b.client)command=commands.find(c=>c.id===lease.id)||null;
    }else if(commands.length){
      command=commands[turn++%commands.length];
      lease={id:command.id,client:b.client,expires:command.expires};
    }
    // Electron may suspend renderer timers in the background. Pace the next
    // read on the Node side, without delaying commands or acknowledgements.
    if(b.worker && b.paced && !command && !b.ack)
      return setTimeout(()=>{if(!res.destroyed)res.json({command:null,paced:true})},85);
    res.json({command});
  });
  function retry(){
    if(!stopped){clearTimeout(timer);timer=setTimeout(listen,350)}
  }
  function listen(){if(!stopped)server.listen(port,host)}
  server.on('error',err=>{
    if(stopped)return;
    if(err.code!=='EADDRINUSE')return console.error('EDA bridge offline',err.message);
    request=http.get({host,port,path:route,agent:false,headers:{Connection:'Upgrade',Upgrade:protocol,'X-Hackflows':'1'}});
    request.setTimeout(2000,()=>request.destroy());
    request.on('error',retry);
    request.on('response',res=>{res.resume();console.error('Incompatible EDA bridge on port',port);if(!stopped)timer=setTimeout(listen,5000)});
    request.on('upgrade',(res,socket,head)=>{
      if(stopped||res.headers.upgrade!==protocol){socket.destroy();return retry()}
      upstream=socket;socket.setTimeout(0);
      socket.once('close',retry);
      channel(socket,head,({id,body})=>socket.write(JSON.stringify({id,value:local(body)})+'\n'));
      server.emit('joined');
    });
  });
  const close=server.close.bind(server);
  server.close=cb=>{
    stopped=true;clearTimeout(timer);request?.destroy();upstream?.destroy();
    for(const p of peers)p.socket.destroy();
    return close(cb);
  };
  listen();
  return server;
};
