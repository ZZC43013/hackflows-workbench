import {mountModel} from './index.js';
import {createViewTools} from './view-tools.mjs';
let viewTools
import {mountVoice} from '/voice.mjs';
import {createEdaClient} from '/eda/workbench.mjs';
import {followSelection} from '/eda/follow-selection.mjs';
import {createLocateTool} from '/eda/agent-tool.mjs';

const $=id=>document.getElementById(id);
const slot=$('model-slot');
const row=document.createElement('div');
row.className='live-bar';
row.innerHTML=`<strong>嘉立创 1.0.3</strong><span id="liveStatus" role="status">正在识别工程…</span>
<button id="syncNow">重新同步</button><button id="fit" title="清除所有高亮、选中、网络、提示并回到默认视角 (快捷键 R)">重置全部</button><button id="zoom">放大选中</button><button id="aiAnalyze" disabled title="调用 DeepSeek Harness 分析当前选中器件与相邻网络">AI 分析</button>
<label title="双表笔位置仅作指引"><input id="probeGuide" type="checkbox" disabled> 3D 表笔</label>
<label><input id="follow" type="checkbox" checked> 点选跟随</label>
<button data-target="current">定位当前页</button><button data-target="pcb">去 PCB</button><button data-target="schematic">去原理图</button>
<span id="receipt" role="status"></span>`;
document.querySelector('header').after(row);
const style=document.createElement('style');
style.textContent=`
main[inert]>aside{visibility:hidden}main[inert]{grid-template-columns:1fr}main[inert]>aside{display:none}#model-slot{min-width:0;min-height:0;overflow:hidden;position:relative}
#model-slot .hf3d-bar,#model-slot .hf3d-insp{display:none}
.live-bar{display:flex;align-items:center;gap:9px;flex-wrap:wrap;padding:7px 14px;background:#111d2a;border-bottom:1px solid #28394a;font-size:12px}
.live-bar strong,#receipt{color:#5ce0c6}.live-bar button{border:1px solid #374a62;color:#e2edf8;background:#1a293c;border-radius:5px;padding:5px 10px;cursor:pointer}
.live-bar button:disabled{opacity:.45;cursor:default}#liveStatus{flex:1;min-width:150px}
#model-slot:empty:before{content:attr(data-notice);position:absolute;inset:0;display:grid;place-items:center;color:#a1b6d0}
`;
style.textContent+=' .cam-card.folded > :not(:first-child){display:none!important}.cam-card.folded{height:auto;min-height:0;padding-block:7px}.live-bar button{white-space:nowrap}';
style.textContent+=`
.hf-overlay-top{position:absolute;top:12px;left:50%;transform:translateX(-50%);z-index:6;
  display:flex;flex-direction:column;align-items:center;gap:8px;width:min(82%,640px);pointer-events:none}
.hf-hud{position:relative;pointer-events:none;
  min-width:260px;max-width:100%;padding:10px 16px;border-radius:12px;
  background:rgba(12,23,36,.9);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);
  border:1px solid rgba(83,227,196,.42);box-shadow:0 12px 32px rgba(0,0,0,.42);
  color:#f1f5f9;opacity:0;transform:translateY(-8px);transition:opacity .22s ease,transform .22s ease,border-color .22s ease}
.hf-hud.visible{opacity:1;transform:translateY(0)}
.hf-hyp-tray{display:flex;flex-wrap:wrap;justify-content:center;gap:6px;max-width:100%;pointer-events:auto}
.hf-hyp-tray[hidden]{display:none}
.hf-hyp-chip{display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:999px;
  background:rgba(15,28,44,.9);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);
  border:1px solid rgba(148,163,184,.42);color:#e2e8f0;font-size:12px;line-height:1.2;
  cursor:pointer;box-shadow:0 6px 18px rgba(0,0,0,.35);transition:border-color .16s ease,background .16s ease,color .16s ease}
.hf-hyp-chip:hover{border-color:#53e3c4;color:#fff;background:rgba(20,44,58,.95)}
.hf-hyp-chip.active{border-color:#53e3c4;background:rgba(15,62,62,.95);color:#ffffff;box-shadow:0 0 0 1px rgba(83,227,196,.4),0 8px 20px rgba(0,0,0,.4)}
.hf-hyp-chip b{color:#5eead4;font-weight:700}
.hf-hyp-close{padding:5px 8px;border-radius:999px;background:rgba(15,28,44,.82);border:1px solid rgba(148,163,184,.35);color:#94a3b8;font-size:12px;cursor:pointer}
.hf-hyp-close:hover{color:#fff;border-color:#f87171}
.hf-hud[data-tone="done"]{border-color:rgba(82,236,198,.62)}
.hf-hud[data-tone="warn"]{border-color:rgba(251,191,102,.78)}
.hf-hud[data-tone="error"]{border-color:rgba(248,113,113,.82)}
.hf-hud-meta{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:11px;color:#93c5fd;margin-bottom:3px;letter-spacing:.2px}
.hf-hud[data-tone="done"] .hf-hud-meta{color:#5eead4}
.hf-hud[data-tone="warn"] .hf-hud-meta{color:#fcd34d}
.hf-hud[data-tone="error"] .hf-hud-meta{color:#fca5a5}
.hf-hud-badge{display:inline-flex;align-items:center;gap:6px;font-weight:600}
.hf-hud-badge::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor;box-shadow:0 0 8px currentColor}
.hf-hud-title{font-size:14.5px;font-weight:700;line-height:1.35;color:#ffffff;overflow-wrap:anywhere}
.hf-hud-detail{font-size:12px;color:#cbd5e1;margin-top:3px;line-height:1.45;overflow-wrap:anywhere;white-space:pre-line}
.hf-hud-bar{height:3px;background:rgba(148,163,184,.2);border-radius:999px;margin-top:8px;overflow:hidden}
.hf-hud-bar>i{display:block;height:100%;width:0;background:#53e3c4;border-radius:999px;transition:width .28s ease}
.hf-hud[data-tone="warn"] .hf-hud-bar>i{background:#fbbf24}
.hf-hud[data-tone="error"] .hf-hud-bar>i{background:#f87171}
`;
document.head.append(style);
const overlayTop=document.createElement('div');
overlayTop.className='hf-overlay-top';
const hudEl=document.createElement('div');
hudEl.className='hf-hud';
hudEl.setAttribute('role','status');
hudEl.setAttribute('aria-live','polite');
hudEl.innerHTML='<div class="hf-hud-meta"><span class="hf-hud-badge"></span><span class="hf-hud-step"></span></div><div class="hf-hud-title"></div><div class="hf-hud-detail"></div><div class="hf-hud-bar"><i></i></div>';
const hypTray=document.createElement('div');
hypTray.className='hf-hyp-tray';
hypTray.hidden=true;
overlayTop.append(hudEl,hypTray);
slot.append(overlayTop);
let hudTimer=null;
window.__hackflowsHud={
  show({badge='执行中',step='',title='',detail='',tone='active',progress=null,autoHideMs=0}={}){
    clearTimeout(hudTimer);hudTimer=null;
    hudEl.dataset.tone=tone;
    hudEl.querySelector('.hf-hud-badge').textContent=badge;
    hudEl.querySelector('.hf-hud-step').textContent=step;
    hudEl.querySelector('.hf-hud-title').textContent=title;
    const detailEl=hudEl.querySelector('.hf-hud-detail');
    detailEl.textContent=detail;
    detailEl.hidden=!detail;
    const barEl=hudEl.querySelector('.hf-hud-bar');
    if(typeof progress==='number'&&Number.isFinite(progress)){
      barEl.hidden=false;
      barEl.firstElementChild.style.width=Math.max(0,Math.min(100,progress*100))+'%';
    }else{barEl.hidden=true;}
    hudEl.classList.add('visible');
    if(autoHideMs>0)hudTimer=setTimeout(()=>hudEl.classList.remove('visible'),autoHideMs);
  },
  hide(){
    clearTimeout(hudTimer);hudTimer=null;
    hudEl.classList.remove('visible');
  },
  showHypotheses(items,onSelect){
    hypTray.innerHTML='';
    if(!Array.isArray(items)||!items.length){hypTray.hidden=true;return;}
    items.forEach((h,i)=>{
      const btn=document.createElement('button');
      btn.type='button';
      btn.className='hf-hyp-chip';
      btn.dataset.hypId=h.id||'H'+(i+1);
      const id=document.createElement('b');
      id.textContent=btn.dataset.hypId;
      btn.append(id,' '+h.title);
      btn.title=`可能原因：${h.cause}\n为什么：${h.why}`;
      btn.onclick=()=>{
        hypTray.querySelectorAll('.hf-hyp-chip').forEach(el=>el.classList.toggle('active',el===btn));
        onSelect?.(h);
      };
      hypTray.append(btn);
    });
    const close=document.createElement('button');
    close.type='button';
    close.className='hf-hyp-close';
    close.textContent='×';
    close.title='收起选项';
    close.onclick=()=>{hypTray.hidden=true;};
    hypTray.append(close);
    hypTray.hidden=false;
  },
  clearHypotheses(){
    hypTray.innerHTML='';
    hypTray.hidden=true;
  }
};
const cam=document.querySelector('.cam-card');
if(cam){
  const fold=document.createElement('button');
  fold.id='camFold';fold.className='btn btn-sm';
  const toggle=collapsed=>{
    cam.classList.toggle('folded',collapsed);
    fold.textContent=collapsed?'展开视频':'收起视频';
    fold.setAttribute('aria-expanded',String(!collapsed));
  };
  cam.firstElementChild.append(fold);
  fold.onclick=()=>toggle(!cam.classList.contains('folded'));
  toggle(innerHeight<900);
}
const main=document.querySelector('main');
let mount, frame, binding, version, busy=false, pending=false, analyzing=false, stopped=false, execute, scope;
const api=()=>frame?.contentWindow?.__hackflowsViewer;
const status=t=>{$('liveStatus').textContent=t;slot.dataset.notice=t};
function update(){
  const s=mount?.getState();
  const selected=s?.sync?.selectedDesignator;
  $('fit').disabled=!s?.viewer?.modelLoaded;
  $('zoom').disabled=!selected;
  $('aiAnalyze').disabled=!selected||analyzing||!version;
  for(const b of row.querySelectorAll('[data-target]')) b.disabled=!selected||!s?.eda?.canLocate||pending||!execute;
  if(s?.eda?.statusLabel && execute) $('liveStatus').textContent=scope+' · '+s.eda.statusLabel;
}
function dispose(){
  binding?.destroy();binding=null;
  mount?.destroy();mount=null;execute=null;
  main.inert=true;
  $('receipt').textContent='';
  document.querySelector('main > aside')?.setAttribute('hidden','');
  update();
}
async function locate(ref,options){
  const owner=mount;
  if(!execute||pending||!owner?.getState().eda.canLocate||api()?.getState().selectedDesignator!==ref)return;
  pending=true;update();$('receipt').textContent='定位 '+ref+'…';
  try {
    const result=await execute({ref,...options});
    if(owner===mount)$('receipt').textContent=result.state==='selected'?'已选中 '+ref:(result.reason||result.state);
    return result;
  }catch(err){if(owner===mount)$('receipt').textContent=err.message;}
  finally{pending=false;update();}
}
async function start(bundle){
  const m=bundle.manifest;
  scope=m.project.name+' / '+m.pcbs[0].name;
  if(m.cachedGeometry) {
    const note=document.createElement('span');
    note.style.color='#ffd479';
    note.textContent='缓存模型 · 工程网表快照';
    note.title='嘉立创未返回 OBJ。使用已核对的历史模型 '+m.cachedGeometry.version;
    row.querySelector('strong').after(note);
  }
  window.hfLiveReference=bundle.testPoints.length>0;
  version=m.exportedAt;
  mount=mountModel({container:slot,manifest:m,showInspector:false,
    viewerUrl:'/?embed=1&probes=1&bundle=active&v='+encodeURIComponent(version),
    eda:{mode:'injected',createEdaClient},onStateChange:update});
  frame=slot.querySelector('iframe');frame.id='viewer';
  const owner=mount;
  const ready=await Promise.race([mount.ready,new Promise(resolve=>setTimeout(()=>resolve({}),30000))]);
  if(owner!==mount)return;
  if(!ready.snapshotVerified||api()?.getState().edaContext?.version!==version)throw Error('模型未就绪或版本不一致，请重新同步');
  const guide=$('probeGuide');
  const points=api().getProbePoints();
  const ground=points.find(p=>p.id==='TP11'&&/^(G|GND)$/i.test(p.net))||points.find(p=>/^(G|GND)$/i.test(p.net));
  guide.disabled=!ground;
  guide.checked=!guide.disabled;
  const picker=document.createElement('div');
  picker.style='position:absolute;bottom:12px;left:12px;z-index:5;padding:8px 10px;border-radius:8px;background:#101d2bf5;border:1px solid #425469;color:#fff;font-size:12px';
  picker.innerHTML='<label style="color:#ff8888">红笔 <select id="redTip"></select></label>　<label>黑笔 <select id="blackTip"></select></label>';
  slot.append(picker);
  const red=$('redTip'),black=$('blackTip');
  for(const select of [red,black]){
    select.style='background:#1b3045;color:white;border:1px solid #516680;border-radius:4px;padding:4px';
    select.add(new Option('跟随选点',''));
    const groups=new Map()
    for(const p of points){
      const key=p.ref||'板上测点'
      if(!groups.has(key)){
        const group=document.createElement('optgroup')
        group.label=key
        groups.set(key,group)
        select.append(group)
      }
      groups.get(key).append(new Option(p.id+' · '+(p.net||'无网络'),p.id))
    }
    select.style.maxWidth='160px'
    select.onchange=()=>api().setProbePoints(red.value,black.value);
  }
  black.value=ground?.id||'';
  guide.onchange=async()=>{
    picker.hidden=true;
    try {
      await api().enableProbeGuide(guide.checked);
      if(guide.checked){red.onchange();picker.hidden=false}
    }
    catch(err){guide.checked=false;guide.title='表笔加载失败 '+err.message;$('receipt').textContent='表笔模块不可用，请重启工作台服务';console.error(err)}
  };
  await guide.onchange();
  if(owner!==mount)return;
  execute=createLocateTool(m);
  viewTools=createViewTools(bundle,()=>main.inert?null:api())
  binding=followSelection({viewer:frame.contentWindow,enabled:()=>$('follow').checked,locate});
  await import('/console.js');
  window.dispatchEvent(new CustomEvent('hf-board',{detail:{version}}));
  document.querySelector('main > aside')?.removeAttribute('hidden');
  main.inert=false;update();
}
async function poll(refresh=false){
  if(busy||stopped)return;
  busy=true;
  try {
    const res=await fetch('/api/auto',{method:'POST',headers:{'Content-Type':'application/json','X-Hackflows':'1'},body:JSON.stringify({refresh}),signal:AbortSignal.timeout(5000)});
    const s=await res.json();
    if(stopped)return;
    $('syncNow').disabled=!!s.busy;
    $('liveStatus').title=s.error||s.errors?.join('\n')||'';
    if(!res.ok||!s.version){
      if(mount)dispose();
      status(s.message?.replace(' · 交互式 BOM · ',' · 工程数据 · ').replace(' · STEP · ',' · 模型处理 · ')||'等待嘉立创工程');return;
    }
    if(version && (Date.parse(version)!==Date.parse(s.version) || !mount)){location.reload();return;}
    if(!mount){
      const bundle=await fetch('/api/exports/active/bundle').then(r=>r.json());
      if(Date.parse(bundle.manifest.exportedAt)!==Date.parse(s.version))return;
      status('正在加载 '+bundle.manifest.project.name);
      start(bundle).catch(err=>{dispose();stopped=true;status(err.message);$('syncNow').disabled=false;});
    }
  }catch(err){if(mount)dispose();status('同步服务不可用 · '+err.message);}
  finally{busy=false;}
}
$('syncNow').onclick=()=>stopped?location.reload():poll(true);
$('fit').onclick=()=>{hud.hide?.();hud.clearHypotheses?.();if(api()?.resetAll)api().resetAll();else{api()?.clearHighlights?.();api()?.clearSelection?.();api()?.clearModelCallout?.();api()?.setCameraPreset('reference');}};
$('zoom').onclick=()=>api()?.focusSelected();
$('aiAnalyze').onclick=async()=>{
  const ctx=api()?.getState()?.edaContext;
  const ref=api()?.getState()?.selectedDesignator;
  if(!ctx||!ref||analyzing)return;
  const owner=mount;
  analyzing=true;update();
  window.__hackflowsHud.show({badge:'AI 分析中',step:ref,title:`正在分析 ${ref} 与相邻网络…`,detail:'基于当前工程网表（只读，不修改图纸）',tone:'active'});
  try{
    const res=await fetch('/api/debug/analyze',{
      method:'POST',
      headers:{'Content-Type':'application/json','X-Hackflows':'1'},
      body:JSON.stringify({project:ctx.project,pcb:ctx.pcb,version:ctx.version,ref})
    });
    const data=await res.json();
    if(owner!==mount)return;
    if(!res.ok)throw Error(data.error||`HTTP ${res.status}`);
    const suspects=Array.isArray(data.suspects)?data.suspects:[];
    window.__hackflowsHud.show({
      badge:'AI 分析完成',
      step:ref,
      title:suspects.length?`${ref} · 发现 ${suspects.length} 个疑点建议`:`${ref} · 暂无明显疑点`,
      detail:data.summary||'',
      tone:suspects.length?'warn':'done'
    });
    window.__hackflowsHud.showHypotheses(
      suspects.map(s=>({id:s.ref,title:s.reason,cause:s.reason,why:'来自 DeepSeek Harness 网表分析（建议项，非实测结论）'})),
      h=>{api()?.selectComponent?.(h.id,{focus:false});}
    );
  }catch(err){
    if(owner===mount)window.__hackflowsHud.show({badge:'分析失败',step:ref,title:err.message||'AI 分析失败',tone:'error',autoHideMs:6000});
  }finally{
    analyzing=false;update();
  }
};
$('follow').onchange=()=>binding?.cancel();
for(const b of row.querySelectorAll('[data-target]')) b.onclick=()=>locate(api()?.getState().selectedDesignator,{target:b.dataset.target,view:({current:'keep',pcb:'auto',schematic:'detail'})[b.dataset.target]});
main.inert=true;update();poll();
mountVoice({viewer:()=>main.inert?null:api(),locate,show:(...args)=>viewTools(...args)});
const sendHeartbeat=()=>{fetch('/api/lifecycle/heartbeat',{method:'POST',headers:{'X-Hackflows':'1'},keepalive:true}).catch(()=>{});};
sendHeartbeat();
const heartbeatTimer=setInterval(sendHeartbeat,2000);
window.addEventListener('pagehide',()=>{clearInterval(heartbeatTimer);navigator.sendBeacon?.('/api/lifecycle/bye','');},{once:true});
const timer=setInterval(poll,1100);
window.addEventListener('pagehide',()=>{stopped=true;clearInterval(timer);dispose()},{once:true});
