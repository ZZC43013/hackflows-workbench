// Browser/Node, in-memory only. No external actions.
export function createMockHost() {
  const ctx={session_id:'mock-1',board_id:'hackflows-v0.6',ref:null,step_id:null,latest:null,agent_target:'mock-native'};
  const listeners=new Set(), cache=new Map(), tasks=new Map();
  let seq=0, step=0, consumed=false;
  const ok=data=>({ok:true,data}), fail=error=>({ok:false,error});
  function emit(type,data){
    const e={v:1,source:'mock',session_id:ctx.session_id,board_id:ctx.board_id,seq:++seq,ts_ms:Date.now(),type,data};
    for(const fn of listeners)fn(structuredClone(e));
  }
  function handle(name,a,id){
    if(name==='viewer.focus'){
      if(!/^TP([1-9]|1[0-5])$/.test(a.ref))return fail('UNKNOWN_REF');
      const focus={ref:a.ref,step_id:'s'+(++step)};
      Object.assign(ctx,focus);consumed=false;
      emit('focus.changed',focus);return ok(focus);
    }
    if(name==='meter.latest')return ctx.latest?ok(ctx.latest):fail('NO_READING');
    if(name==='meter.confirm'){
      if(!step||ctx.step_id!==a.step_id||a.ref!==ctx.ref||consumed)return fail('STALE_STEP');
      consumed=true;
      const value=({TP1:5.01,TP2:3.29,TP3:5,TP4:.02,TP11:0})[a.ref];
      emit('probe.confirmed',{ref:a.ref,step_id:a.step_id});
      if(value===undefined){emit('device.error',{ref:a.ref,code:'TIMEOUT'});return fail('TIMEOUT')}
      ctx.latest={ref:a.ref,step_id:a.step_id,value,unit:'V',mode:'dc_voltage',timestamp:Date.now()/1000,source:'mock'};
      emit('meter.reading',ctx.latest);return ok(ctx.latest);
    }
    if(name==='cam.status')return ok({heartbeat:'timeout',i2c:null,source:'mock'});
    if(name==='agent.submit'){
      if(!a.text)return fail('EMPTY_TASK');
      const task_id='t'+(tasks.size+1),t={task_id,native_task_id:'mock-'+task_id};
      tasks.set(task_id,t);
      emit('task.submitted',{...a,request_id:id,task_id});
      emit('task.accepted',t);emit('task.running',t);return ok(t);
    }
    const t=tasks.get(a.task_id);
    if(!t)return fail('UNKNOWN_TASK');
    if(name==='agent.open')return ok({...t,source:'mock'});
    if(t.done)return fail('TASK_CLOSED');
    if(name==='agent.append'){emit('task.append',a);return ok(t)}
    if(name==='agent.cancel'){t.done=true;emit('task.cancelled',t);return ok(t)}
    return fail('UNSUPPORTED');
  }
  return {
    getContext:async()=>structuredClone(ctx),
    subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn)},
    async invoke(name,args={},request_id){
      if(!request_id)return fail('MISSING_ID');
      if(!cache.has(request_id))cache.set(request_id,structuredClone(handle(name,args,request_id)));
      return structuredClone(cache.get(request_id));
    },
    finish(task_id,summary='模拟分析完成，请复核复位链路'){
      const t=tasks.get(task_id);if(!t||t.done)return false;
      t.done=true;emit('task.succeeded',{...t,summary});return true;
    }
  };
}
