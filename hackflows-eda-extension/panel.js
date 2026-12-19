import {createEdaClient} from './workbench.mjs';
// Load on the workbench page, alongside console.js.
const frame=document.getElementById('viewer');
const bar=document.createElement('div');
bar.style.cssText='display:flex;align-items:center;gap:10px;font-size:12px;color:#73deca';
bar.innerHTML='<span aria-live="polite">EDA · 等待工程</span><button id="hf-fit" type="button">整板</button><button id="hf-focus" type="button" disabled>放大选中</button><button disabled type="button">定位到 EDA</button>';
bar.className='hf-navigation';
const style=document.createElement('style');
style.textContent='header{flex-wrap:wrap;row-gap:4px;padding-block:5px}header button:not(.nav-tab){border:1px solid #354b60;color:#daebfa;background:#1a2a3b;padding:5px 9px;border-radius:6px;white-space:nowrap;cursor:pointer}header button:not(.nav-tab):hover:enabled{border-color:#68e1ca;color:#68e1ca}header button:disabled{opacity:.5;cursor:default}.hf-navigation{flex-wrap:wrap}';
document.head.append(style);
document.querySelector('header').append(bar);
const [label,fit,focus,button]=bar.children;
const view=()=>frame.contentWindow?.__hackflowsViewer;
fit.onclick=()=>{view()?.switchTab?.('3d');if(view()?.fitBoard)view().fitBoard();else view()?.setCameraPreset('iso')};
focus.onclick=()=>{view()?.switchTab?.('3d');view()?.focusSelected?.()};

bar.insertAdjacentHTML('beforeend','<button id="hf-pcb" disabled>去 PCB</button><button id="hf-sch" disabled>去原理图</button><label style="white-space:nowrap"><input type="checkbox" id="hf-follow" checked>点选跟随</label>');
const pcb=bar.querySelector('#hf-pcb'),sch=bar.querySelector('#hf-sch'),follow=bar.querySelector('#hf-follow');
const actions=[button,pcb,sch];
bar.insertAdjacentHTML('beforeend','<select aria-label="网络高亮" style="max-width:135px;color:#91edda;background:#132333;border:1px solid #36536a;border-radius:5px;padding:5px"><option value="">网络高亮</option></select><button type="button">清空选择</button><span title="Ctrl / Shift 单击增减器件，Alt 单击焊盘或走线">Ctrl 多选 · Alt 选网络</span>');
const networks=bar.querySelector('select'),reset=networks.nextElementSibling,hint=reset.nextElementSibling;
reset.insertAdjacentHTML('beforebegin','<button type="button" disabled>选关联器件</button><button type="button" title="反选当前板全部未选器件，最多 64 个">反选</button>');
const invert=reset.previousElementSibling,related=invert.previousElementSibling;
invert.onclick=()=>view()?.invertGroup?.();
related.onclick=()=>{
 const api=view(),net=api?.getState()?.activeNet;
 if(net)api.selectGroup(api.circuitRefs(net),'multi');
};
networks.onchange=()=>{if(networks.value)view()?.selectCircuit?.(networks.value,'net');else reset.click()};
reset.onclick=()=>view()?.selectGroup?.([],'multi');
let lastNet,shownHighlight,remoteSelection=false;
let limitUntil=0;
function describe(){
 if(Date.now()<limitUntil)return;
 const refs=view()?.getSelection?.()||[],s=view()?.getState();
 networks.value=s?.activeNet||'';
 const members=s?.activeNet?view()?.circuitRefs?.(s.activeNet)||[]:[];
 related.disabled=!members.length||members.length>64;
 related.textContent=members.length?'选关联器件 ('+members.length+')':'选关联器件';
 related.title=members.length>64?'一次最多选 64 个器件':members.join('、');
 hint.textContent=refs.length>1?'已选 '+refs.length+' 个 · '+refs.slice(0,4).join(' ')+(refs.length>4?' …':''):
  s?.selectedPad?s.selectedDesignator+'.'+s.selectedPad:'Ctrl 多选 · Shift 框选 · Alt 网络';
}
async function control(job,s){
 const c=s.edaContext;
 const client=createEdaClient({project:{uuid:c.project},pcbs:[{uuid:c.pcb}],exportedAt:c.version});
 const r=await client[job.method](...job.args);
 const until=Date.now()+5000;
 while(Date.now()<until){
   await new Promise(resolve=>setTimeout(resolve,100));
   const status=await client.status();
   if(status.outcome?.id!==r.outcome.id)throw Error('选择已变化');
   if(!status.pending){
     if(['failed','timeout'].includes(status.outcome.state))throw Error(status.outcome.reason||'选择失败');
     return;
   }
 }
 throw Error('等待回执超时');
}
let requesting=false,waiting=null,delay,queued=false;
function run(target,mode='detail'){
 const s=view()?.getState();
 if(!s?.selectedDesignator || !s.edaContext || frame.style.visibility==='hidden')return;
 waiting={ref:s.selectedDesignator,version:s.edaContext.version,target,mode};
 void dispatch();
}
async function dispatch(){
 if(requesting||!waiting)return;
 const job=waiting;
 const s=view()?.getState();
 if(!s || s.edaContext?.version!==job.version || (!job.method && s.selectedDesignator!==job.ref)){waiting=null;return}
 waiting=null;requesting=true;
 try{
  if(job.method)return await control(job,s);
  const result=await window.hackflowsEda.locate(job.ref,{target:job.target,view:job.mode});
  if(result.state!=='selected')label.textContent=result.reason||'未能定位';
 }catch(e){label.textContent='EDA · '+e.message}
 finally{requesting=false;wake();if(waiting)void dispatch()}
}
button.onclick=()=>run('current');
pcb.onclick=()=>run('pcb','auto');
sch.onclick=()=>run('schematic');
follow.onchange=()=>{clearTimeout(delay);delay=null;waiting=null};
function wake(){if(busy)queued=true;else update()}
const events=new EventSource('/api/eda/events');
events.onmessage=wake;
window.addEventListener('pagehide',()=>events.close());
frame.addEventListener('load',()=>{
 frame.contentWindow.addEventListener('hf-limit',()=>{limitUntil=Date.now()+2900;hint.textContent='一次最多选择 64 个器件';window.setTimeout(describe,3000)});
 frame.contentWindow.addEventListener('hackflows:selection-change',({detail:d})=>{
   describe();
   const s=view()?.getState(),oldNet=lastNet;
   lastNet=s?.activeNet;
   focus.disabled=!s?.selectedDesignator;
   if(!follow.checked || !['canvas','search','multi','net','net-toggle','pad','clear'].includes(d?.source)){wake();return}
   clearTimeout(delay);
   const version=s?.edaContext?.version,refs=view()?.getSelection?.()||[];
   delay=setTimeout(()=>{
     delay=null;
     if(!follow.checked || !version || view()?.getState()?.edaContext?.version!==version)return;
     let method,args=[];
     if(d.source==='pad'||(d.source==='net-toggle' && d.selectedPad && d.activeNet)){
       method='selectPad';args=[d.designator,d.selectedPad];
     }else if(d.activeNet){method='highlightNet';args=[d.activeNet]}
     else if(d.source==='net-toggle' && oldNet){method='unhighlightNet';args=[oldNet]}
     else if(refs.length>1){method='selectComponents';args=[refs]}
     else if(!d.designator){method='clearSelection'}
     else return run('current','keep');
     waiting={version,method,args};void dispatch();
   },100);
   wake();
 });
});
let busy=false, delivered, previous;
async function update(op='status'){
  if(busy)return;
  busy=true;
  try {
    const api=frame.contentWindow.__hackflowsViewer;
    const s=api?.getState();
    if(!s?.componentCount || s.projectId!=='hackflows' || !s.edaContext) {
      actions.forEach(b=>b.disabled=true); label.textContent='EDA · 等待 Hackflows 快照'; return;
    }
    if(previous!==api){
      delivered=null;previous=api;lastNet=null;shownHighlight=null;remoteSelection=false;
      networks.length=1;describe();
    }
    if(networks.length===1 && s.modelLoaded)for(const net of api.getNets?.()||[])networks.add(new Option(net,net));
    const response=await fetch('/api/eda/'+op,{method:'POST',headers:{'Content-Type':'application/json','X-Hackflows':'1'},
      body:JSON.stringify({...s.edaContext,ref:s.selectedDesignator}),signal:AbortSignal.timeout(2500)});
    if(!response.ok)throw Error(response.status===409?'请检查工程或刷新快照':'服务不可用');
    const data=await response.json();
    if(frame.contentWindow.__hackflowsViewer!==api || api.getState().edaContext?.version!==s.edaContext.version ||
       api.getState().projectId!=='hackflows')return;
    focus.disabled=!s.selectedDesignator; actions.forEach(b=>b.disabled=!data.online || !s.selectedDesignator || data.pending);
    label.textContent=data.online?'EDA · '+(data.result || '已连接'):'EDA · 离线';
    if(!data.online||!s.modelLoaded||delay||waiting||requesting)return;
    const event=data.event;
    if(data.highlight!==shownHighlight){
      shownHighlight=data.highlight;
      if(shownHighlight && api.selectCircuit?.(shownHighlight)){
        delivered=event?.id;remoteSelection=true;describe();return;
      }
      if(!shownHighlight && s.activeNet){
        api.selectGroup?.([],'eda');delivered=null;
      }
    }
    if(!event){
      if(remoteSelection && delivered && !shownHighlight)api.selectGroup?.([],'eda');
      remoteSelection=false;delivered=null;
    }else if(event.id!==delivered){
      if(s.activeTab!=='3d')api.switchTab?.('3d');
      let ok;
      if(event.refs)ok=api.selectGroup?.(event.refs);
      else if(event.ref)ok=api.selectComponent(event.ref,{focus:false,source:'eda',activeNet:event.net,selectedPad:event.pad});
      else if(event.net)ok=api.selectCircuit?.(event.net);
      if(ok){delivered=event.id;remoteSelection=true}
      else label.textContent='3D 未找到 '+(event.net||event.ref||'所选器件');
    }
    describe();
  } catch(e){label.textContent='EDA · '+e.message; button.disabled=true;}
  finally{busy=false;if(queued){queued=false;queueMicrotask(wake)}}
}

setInterval(()=>update(),1200);



