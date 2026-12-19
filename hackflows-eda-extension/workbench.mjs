/** One client per loaded snapshot. Never auto-retry a locate request. */
export function createEdaClient(manifest, base='/api/eda') {
  const scope={project:manifest?.project?.uuid,pcb:manifest?.pcbs?.[0]?.uuid,version:manifest?.exportedAt};
  if(manifest?.pcbs?.length!==1 || Object.values(scope).some(v=>!v)) throw Error('需要单板快照');
  async function call(op,ref,{target,view,action,refs,net,pad}={}){
    const res=await fetch(base+'/'+op,{method:'POST',headers:{'Content-Type':'application/json','X-Hackflows':'1'},
      body:JSON.stringify({...scope,ref,target,view,action,refs,net,pad}),signal:AbortSignal.timeout(2500)});
    if(!res.ok) throw Object.assign(Error('EDA HTTP '+res.status),{status:res.status});
    const data=await res.json();
    if(data.apiVersion!==1) throw Error('EDA 协议不兼容');
    return data;
  }
  return {
    status:()=>call('status'),
    circuit:net=>call('circuit',null,{net}),
    locate:(ref,options)=>call('locate',ref,options),
    selectPad:(ref,pad)=>call('locate',ref,{action:'pad',pad:String(pad)}),
    clearSelection:()=>call('locate',null,{action:'clear'}),
    selectComponents:refs=>call('locate',null,{action:'multi',refs}),
    highlightNet:net=>call('locate',null,{action:'highlight',net}),
    unhighlightNet:net=>call('locate',null,{action:'unhighlight',net}),
    watch(onStatus,onError=console.error){
      let closed=false,timer,last,busy=false,queued=false;
      const stream=typeof EventSource==='function'?new EventSource(base+'/events'):null;
      if(stream)stream.onmessage=()=>{clearTimeout(timer);if(busy)queued=true;else poll()};
      async function poll(){busy=true;
        try{
          const s=await call('status');
          if(closed)return;
          const changed=s.event?.id!==last;
          last=s.event?.id;
          onStatus(s,changed?s.event?.ref:null);
        }catch(e){if(!closed)onError(e)}
        finally{busy=false;if(!closed)timer=setTimeout(poll,queued?0:stream?1200:200);queued=false}
      }
      poll();
      return ()=>{closed=true;stream?.close();clearTimeout(timer)};
    }
  };
}

/** Use the debug host origin. The frame stays in memory for up to 30 seconds. */
export async function publishCameraFrame(manifest,image,points,base='/api/debug'){
  const {project,pcbs,exportedAt}=manifest;
  if(!project?.uuid||pcbs?.length!==1||!pcbs[0]?.uuid||!exportedAt)throw Error('需要单板快照');
  const res=await fetch(base+'/frame',{method:'POST',headers:{'Content-Type':'application/json','X-Hackflows':'1'},
    body:JSON.stringify({project:project.uuid,pcb:pcbs[0].uuid,version:exportedAt,image,points}),signal:AbortSignal.timeout(3000)});
  if(!res.ok)throw Error('相机帧被拒绝 HTTP '+res.status);
  return res.json();
}
