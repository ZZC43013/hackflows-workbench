async function post(route,data,signal){
  const r=await fetch(route==='agent'?'/api/agent':'/voice/'+route,{method:'POST',signal,
    headers:{'Content-Type':'application/json','X-Hackflows':'1'},body:JSON.stringify(data)})
  const body=await r.json()
  if(!r.ok)throw Error(body.error||'服务不可用')
  return body
}

export function mountVoice({viewer,locate,show}){
  const $=id=>document.getElementById(id)
  const dock=document.createElement('section')
  dock.className='hf-voice-dock'
  const voiceStyle=document.createElement('style')
  voiceStyle.textContent=`
.hf-voice-dock{position:relative;z-index:20;background:#0e1926;border-top:1px solid #2b3f54;flex:none}
#muteMic:disabled,#quiet:disabled,#packet{display:none}
#captions:empty{display:none}
#jobs{position:fixed;left:10px;right:calc(clamp(348px, 28vw, 412px) + 14px);bottom:48px;z-index:19;
  max-height:152px;overflow-y:auto;padding:6px 8px;overflow-wrap:anywhere;
  background:rgba(12,23,36,.92);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);
  border:1px solid #2d445c;border-bottom:none;border-radius:10px 10px 0 0;
  box-shadow:0 -8px 24px rgba(0,0,0,.38)}
#jobs:empty,#jobs.collapsed{display:none}
@media (max-width: 960px){
  #jobs{right:10px}
}
#jobsToggle[hidden]{display:none}
#jobs::-webkit-scrollbar{width:6px;height:6px}
#jobs::-webkit-scrollbar-thumb{background:#2d4359;border-radius:999px}
.hf-job{background:#132233;border:1px solid #263a4f;border-radius:8px;padding:6px 9px;margin-bottom:6px}
.hf-job:last-child{margin-bottom:0}
.hf-job-head{display:flex;align-items:center;gap:6px;flex-wrap:nowrap;min-width:0}
.hf-job-src{font-size:10.5px;font-weight:700;padding:1px 6px;border-radius:999px;background:rgba(83,227,196,.14);color:#5eead4;border:1px solid rgba(83,227,196,.35);flex:none}
.hf-job-cmd{font-size:12px;font-weight:600;color:#f1f5f9;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hf-job-meta{display:none}
.hf-job-cancel{background:#2a1f24;color:#fca5a5;border:1px solid #6b3340;border-radius:5px;padding:1px 7px;font-size:11px;cursor:pointer;flex:none}
.hf-job-cancel:hover{background:#3a252d;color:#fecaca}
.hf-job-status{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin-top:3px;font-size:11.5px;line-height:1.4;color:#cbd5e1}
.hf-job-trace{margin-top:3px;font-size:11px;color:#7fa3bd;display:flex;flex-wrap:wrap;gap:2px 10px}
.hf-job-trace:empty{display:none}
.hf-hyp-grid{display:flex;gap:7px;margin-top:6px;overflow-x:auto;padding-bottom:2px}
.hf-hyp-grid::-webkit-scrollbar{height:5px}
.hf-hyp-grid::-webkit-scrollbar-thumb{background:#2d4359;border-radius:999px}
.hf-hyp-card{display:flex;flex-direction:column;gap:3px;text-align:left;flex:0 0 210px;
  background:#15273a;color:#e2edf8;border:1px solid #2e4863;border-radius:8px;padding:6px 9px;
  cursor:pointer;font:inherit;font-size:11px;line-height:1.35;
  transition:border-color .14s ease,background .14s ease}
.hf-hyp-card:hover{border-color:#53e3c4;background:#1a3348}
.hf-hyp-card.active{border-color:#53e3c4;background:#13363f;box-shadow:0 0 0 1px rgba(83,227,196,.35)}
.hf-hyp-top{display:flex;align-items:center;gap:5px}
.hf-hyp-badge{font-size:10px;font-weight:700;padding:0 5px;border-radius:5px;background:rgba(83,227,196,.18);color:#5eead4;border:1px solid rgba(83,227,196,.45);flex:none}
.hf-hyp-title{font-size:11.5px;font-weight:700;color:#f8fafc;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hf-hyp-cta{display:none}
.hf-hyp-row{display:flex;gap:4px;align-items:baseline;font-size:10.5px;color:#cbd5e1;overflow:hidden}
.hf-hyp-row>span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hf-hyp-label{font-size:10px;font-weight:600;padding:0 4px;border-radius:4px;flex:none}
.hf-hyp-label.cause{color:#fcd34d;background:rgba(251,191,36,.12);border:1px solid rgba(251,191,36,.32)}
.hf-hyp-label.why{color:#7dd3fc;background:rgba(56,189,248,.12);border:1px solid rgba(56,189,248,.3)}
.hf-hyp-foot{display:none}
`
  document.head.append(voiceStyle)
  dock.innerHTML=`<div id="jobs" aria-live="polite"></div>
    <form class="live-bar"><button type="button" id="talk">开启全双工</button>
    <button type="button" id="muteMic" disabled>静音</button><button type="button" id="quiet" disabled>关闭声音</button>
    <strong id="callState">文字可用</strong>
    <input id="order" aria-label="工作台指令" maxlength="1500" style="flex:1;min-width:180px;background:#091423;color:white;border:1px solid #37516c;border-radius:6px;padding:7px" placeholder="向 DeepSeek 描述你想检查的问题或操作">
    <button id="askAgent" title="直接调用 Agent，无需开启通话">发送给 Agent</button><button type="button" id="jobsToggle" hidden title="收起或展开 Agent 回复面板">收起</button><button type="button" id="packet" disabled hidden title="下载当前选中元件的标准 JSON">数据未就绪</button></form><div id="captions" style="padding:0 14px;max-height:42px;overflow:auto"></div>`
  document.body.append(dock)
  const jobs=$('jobs'), jobsToggle=$('jobsToggle'), mic=$('talk'),mute=$('muteMic'),quiet=$('quiet'),state=$('callState')
  let jobsCollapsed=false
  const syncJobsBar=()=>{
    const count=jobs.childElementCount
    jobsToggle.hidden=count===0
    jobs.classList.toggle('collapsed',jobsCollapsed||count===0)
    jobsToggle.textContent=jobsCollapsed?`展开 (${count})`:'收起'
    const formH=dock.offsetHeight||48
    jobs.style.bottom=formH+'px'
  }
  jobsToggle.onclick=()=>{jobsCollapsed=!jobsCollapsed;syncJobsBar()}
  window.addEventListener('resize',syncJobsBar)
  let call,tail=Promise.resolve()
  const pending=new Map()
  const queue=[],download=$('packet')
  let session,writing,timer
  const modelIds=['btnMaterialMode','btnWireframe','btnFlylines3d','btnAutoRotate','btnGrid','btnTheme3d','btnScreenshot3d','btnSchFit','btnSchZoomIn','btnSchZoomOut','btnSchClear','btnSchTheme','chkPcbOverlay','btnPcbFit']
  const modelDoc=()=>$('viewer')?.contentDocument
  const control=id=>modelIds.includes(id)?modelDoc()?.getElementById(id):$(id)
  const controls=[...modelIds,'camFold','live','demo','camConnect','camDisconnect','follow','probeGuide','muteMic','quiet','packet','syncNow']
  let lastReceipts=[]
  function inspect(){
    const consoleState=window.__hackflowsConsole?.getState()
    const labels=['projectPill','liveStatus','receipt','tag','reading','unit','mode','time','low','high','message','camBadge','camStatus','camError','callState','consoleInspector','target','history']
    return {
      probePoints:(viewer()?.getProbePoints?.()||[]).map(({id,net})=>({id,net})),lastReceipts,viewer:viewer()?.getState(),drawer:consoleState?.activeDrawerTab,meterTarget:consoleState?.meterTarget,
      probes:viewer()?.getProbePair(),canConfirm:$('save')?.disabled===false,
      followSelection:{red:$('redTip')?.value==='',black:$('blackTip')?.value===''},
      panels:Object.fromEntries(labels.map(id=>[id,$(id)?.textContent.trim().slice(0,1800)])),
      modelPanels:Object.fromEntries(['status3d','schMatchInfo','schZoomLabel','pcbInfoText','pcbStatus','pcbComponentDetail','bomCount','filesList'].map(id=>[id,modelDoc()?.getElementById(id)?.textContent.trim().slice(0,700)])),
      pages:Array.from(modelDoc()?.getElementById('schPageSelect')?.options||[],o=>({value:o.value,title:o.text})),
      controls:controls.map(control).filter(Boolean).map(el=>({id:el.id,label:el.textContent||el.parentNode.textContent,disabled:el.disabled,checked:el.checked}))
    }
  }
  const context=()=>{
    const s=window.__hackflowsConsole?.getState(),sample=s?.latestSample
    return {ui:inspect(),probes:viewer()?.getProbePair?.()||null,selected:viewer()?.getState().selectedDesignator,
      current:sample&&Math.abs(Date.now()-1000*sample.timestamp)<5000?
        {source:s.liveConnected?'live':'mock',value:sample.value,unit:sample.unit,mode:sample.mode,time:sample.timestamp*1000}:null}
  }
  window.addEventListener('hf-board',e=>{
    lastReceipts=[]
    session=post('start',e.detail)
    session.then(()=>{download.disabled=false;download.textContent='导出 JSON'}).catch(err=>{download.textContent=err.message})
  })
  async function flush(){
    if(!session)throw Error('工程数据尚未就绪')
    const {id}=await session
    while(queue.length){
      if(!writing){
        const events=queue.slice(0,40)
        writing=post('events',{sid:id,events}).then(()=>{
          queue.splice(0,events.length);download.textContent='导出 JSON'
        }).finally(()=>{writing=null})
      }
      await writing
    }
    return id
  }
  window.addEventListener('hf-meter',e=>{
    if(!session)return
    queue.push({...e.detail,key:crypto.randomUUID()})
    const send=()=>{clearTimeout(timer);timer=null;flush().catch(()=>{download.textContent='未保存 · 重试'})}
    if(e.detail.kind!=='sample'||queue.length>=10)send()
    else if(!timer)timer=setTimeout(send,500)
  })
  window.addEventListener('pagehide',()=>{
    if(session&&queue.length)session.then(({id})=>fetch('/voice/events',{method:'POST',keepalive:true,
      headers:{'Content-Type':'application/json','X-Hackflows':'1'},
      body:JSON.stringify({sid:id,events:queue.slice(0,40)})})).catch(()=>{})
  })
  const packet=async command=>post('packet',{command,sid:await flush(),context:context()})
  download.onclick=async()=>{
    try{
      const data=await packet('')
      const link=document.createElement('a')
      link.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}))
      link.download='hackflows-'+data.sid+'-'+data.until+'.json'
      link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000)
    }catch(e){state.textContent=e.message}
  }
  const hud=()=>window.__hackflowsHud
  const sleepAbortable=(ms,signal)=>new Promise((resolve,reject)=>{
    if(signal?.aborted)return reject(signal.reason||new DOMException('已取消','AbortError'))
    const onAbort=()=>{clearTimeout(t);reject(signal.reason||new DOMException('已取消','AbortError'))}
    const t=setTimeout(()=>{signal?.removeEventListener('abort',onAbort);resolve()},ms)
    signal?.addEventListener('abort',onAbort,{once:true})
  })
  const waitCameraIdle=async(v,signal,timeoutMs=2200)=>{
    const deadline=performance.now()+timeoutMs
    while(v&&viewer()===v&&typeof v.isCameraIdle==='function'&&!v.isCameraIdle()&&performance.now()<deadline){
      signal?.throwIfAborted()
      await sleepAbortable(60,signal)
    }
  }
  const describeStep=({action,ref=''})=>{
    const labels={
      view:`切换视图 · ${({'3d':'3D 模型',sch:'原理图',pcb:'PCB',bom:'BOM & 文件'})[ref]||ref}`,
      drawer:`切换面板 · ${({component:'器件',testpoint:'测点',history:'记录'})[ref]||ref}`,
      camera:`切换视角 · ${ref}`,
      fit:'恢复整板视角',
      zoom:`放大查看 ${ref||'选中器件'}`,
      select:`选中器件 ${ref}`,
      net:`聚焦网络 ${ref}`,
      clear:'清除选区',
      search:`搜索 ${ref}`,
      page:'切换原理图页',
      pcb:`定位 PCB · ${ref||'选中器件'}`,
      schematic:`定位原理图 · ${ref||'选中器件'}`,
      xray:'开启透视模式',
      solid:'关闭透视模式',
      show:'联动高亮视图',
      read:'读取当前仪表值',
      note:'保存调试笔记',
      save:'确认记录测点',
      inspect:'读取工作台状态',
      probeStatus:'查询表笔位置',
      control:`执行控件 · ${ref}`
    }
    if(action==='probe'){
      const [r,b]=String(ref).split(',').map(x=>x.trim().toUpperCase())
      return `移动表笔 · 红笔 ${r==='-'?'保持':r} / 黑笔 ${b==='-'?'保持':b}`
    }
    return labels[action]||`${action}${ref?' · '+ref:''}`
  }
  const visualActions=new Set(['view','camera','fit','zoom','select','net','clear','pcb','schematic','xray','solid','probe','show'])
  async function apply({action,ref,reply,views},command,signal){
    if(action==='none')return reply
    const v=viewer()
    if(!v)throw Error('工程尚未就绪，请先同步嘉立创')
    const consoleApi=window.__hackflowsConsole
    if(action==='inspect')return '已读取工作台状态'
    if(action==='view'&&['3d','sch','pcb','bom'].includes(ref)){consoleApi.setViewTab(ref);return '已切换视图 '+ref}
    if(action==='drawer'&&['component','testpoint','history'].includes(ref)){consoleApi.setDrawerTab(ref);return '已切换面板 '+ref}
    if(action==='camera'&&['iso','reference','top','bottom','front'].includes(ref)){v.setCameraPreset(ref);return '已切换相机 '+ref}
    if(action==='clear'){v.clearSelection();return '已清除选区'}
    if(action==='net'&&ref&&ref.length<=100){v.focusNet(ref);return '已请求聚焦网络 '+ref}
    if(action==='search'&&typeof ref==='string'&&ref.length<=120){
      const tab=v.getState().activeTab
      const input=modelDoc()?.getElementById(({sch:'schSearchInput',pcb:'pcbSearchInput',bom:'bomSearchInput','3d':'search3dInput'})[tab])
      if(!input)throw Error('当前页无法搜索')
      input.value=ref
      input.dispatchEvent(new Event('input',{bubbles:true}))
      modelDoc().getElementById(({sch:'btnSchSearch',pcb:'btnPcbSearch','3d':'btnSearch3d'})[tab])?.click()
      return '已搜索 '+ref
    }
    if(action==='page'){
      const select=modelDoc()?.getElementById('schPageSelect')
      if(!select||![...select.options].some(o=>o.value===ref))throw Error('原理图页不存在')
      select.value=ref
      select.dispatchEvent(new Event('change',{bubbles:true}))
      return '已请求切换原理图页'
    }
    if(action==='control'&&controls.includes(ref)){
      const el=control(ref)
      if(!el||el.disabled)throw Error('控件不可用 '+ref)
      el.click()
      return '已触发 '+ref
    }
    if(action==='probe'||action==='probeStatus'){
      const guide=$('probeGuide'),red=$('redTip'),black=$('blackTip')
      if(!guide||guide.disabled||!red||!black)throw Error('当前工程没有已验证的表笔测点')
      if(action==='probe'){
        const ids=String(ref).split(',').map(id=>id.trim().toUpperCase().replace(':','.'))
        if(ids.length!==2||ids.every(id=>id==='-')||ids.some(id=>id!=='-'&&![...red.options].some(o=>o.value===id)))throw Error('当前 PCB 没有可定位的测点或引脚 '+ref)
        if(!guide.checked){guide.checked=true;await guide.onchange()}
        signal.throwIfAborted()
        if(!guide.checked||viewer()!==v)throw Error('表笔尚未就绪')
        if(ids[0]!=='-')red.value=ids[0]
        if(ids[1]!=='-')black.value=ids[1]
        consoleApi.setViewTab('3d')
        if(red.value.includes('.') && black.value){
          const [component,pad]=red.value.split('.')
          v.selectComponent(component,{source:'probe',focus:false,selectedPad:pad})
        }
        red.onchange()
        const expected=v.getProbePair(),deadline=performance.now()+12000
        if(!expected)throw Error('表笔未显示')
        while(!v.probesLanded()){
          signal.throwIfAborted()
          if(viewer()!==v||performance.now()>deadline)throw Error('3D 落笔未完成')
          await sleepAbortable(80,signal)
        }
        v.presentProbes()
        await waitCameraIdle(v,signal)
        const actual=v.getProbePair()
        if(actual?.red!==expected.red||actual?.black!==expected.black)throw Error('表笔位置已改变')
        return '3D 已落笔 · 红笔 '+actual.red+' · 黑笔 '+actual.black+' · 非实测'
      }
      const p=v.getProbePair()
      return p?'3D 指引 · 红笔 '+p.red+' · 黑笔 '+p.black:'表笔未显示'
    }
    if(action==='show')return show(views,signal)
    if(action==='read'){
      const m=context().current
      return m?(m.source==='mock'?'模拟 ':'实测 ')+m.value+' '+m.unit:'没有有效读数'
    }
    if(action==='note'){
      const cur=context()
      const probeInfo=cur.probes?.red?.id||cur.probes?.black?.id?` [红笔:${cur.probes?.red?.id||'-'} 黑笔:${cur.probes?.black?.id||'-'}]`:''
      const readInfo=cur.current?` (${cur.current.source==='mock'?'模拟':'实测'} ${cur.current.value} ${cur.current.unit})`:''
      const noteText=String(ref||command).slice(0,1400)+probeInfo+readInfo
      const snap=window.__hackflowsCamera?.snapshot?.()
      queue.push({key:crypto.randomUUID(),source:'operator',kind:'note',ref:cur.selected||cur.probes?.red?.ref||'',data:{text:noteText.slice(0,1500),...(snap?.dataUrl?{snapshot:snap.dataUrl}:{})}})
      await flush()
      return snap?'笔记与抓拍照片已保存':'笔记已保存'
    }
    if(action==='save'){
      if(typeof consoleApi?.saveMeasurement==='function'){
        const note=typeof ref==='string'?ref.trim().slice(0,80):''
        const rec=consoleApi.saveMeasurement({note})
        if(!rec)throw Error('当前没有 5 秒内的新鲜实测读数，请确认仪表已连接且有读数')
        await flush()
        const pairText=rec.redTip&&rec.blackTip?` · 红 ${rec.redTip} / 黑 ${rec.blackTip}`:''
        return `已记录${rec.source==='live'?'实测':'读数'} · ${rec.target}${pairText} · ${rec.value} ${rec.unit}${rec.note?' · '+rec.note:''}`
      }
      const tpBtn=$('save')
      const anyBtn=$('meterSave')
      const targetBtn=(tpBtn&&!tpBtn.disabled)?tpBtn:(anyBtn&&!anyBtn.disabled)?anyBtn:null
      if(!targetBtn)throw Error('请先选择测点或引脚并等待有效读数')
      signal.throwIfAborted()
      const old=$('history')?.firstElementChild
      targetBtn.click()
      await new Promise(resolve=>setTimeout(resolve,40))
      const newest=$('history')?.firstElementChild
      if(old===newest)throw Error('读数过期或未满足记录条件，请重新确认')
      await flush()
      return '已记录 '+(newest?.innerText||'当前读数')
    }
    if(ref&&['select','pcb','schematic','zoom'].includes(action)){
      if(!/^[A-Z]{1,8}\d{1,6}$/.test(ref))throw Error('无效位号')
      v.selectComponent(ref,{focus:true,source:action==='select'?'voice':'agent-target'})
      if(v.getState().selectedDesignator!==ref)throw Error('未找到 '+ref)
      if(action==='select')return '已选中 '+ref
    }
    if(action==='fit'){v.setCameraPreset('reference');return '已恢复整板视角'}
    if(action==='xray'||action==='solid'){v.setXray(action==='xray');return action==='xray'?'已开启透视':'已关闭透视'}
    const selected=v.getState().selectedDesignator
    if(!selected)throw Error('请先选中元件')
    if(action==='zoom'){v.focusSelected();return '已放大 '+selected}
    if(['pcb','schematic'].includes(action)){
      const result=await locate(selected,{target:action,view:action==='pcb'?'auto':'detail'})
      return result?.state==='selected'?'已定位 '+selected:result?.reason||'嘉立创定位未完成，请检查连接'
    }
    throw Error('不支持该操作')
  }
  const listeners=new Set(),records=new Map()
  let activeHypCtrl=null
  async function playHypothesis(h,command){
    activeHypCtrl?.abort()
    const ctrl=new AbortController()
    activeHypCtrl=ctrl
    const start=viewer()
    if(!start){
      hud()?.show({badge:'未就绪',step:h.id||'排查',title:h.title,detail:'请先同步嘉立创工程',tone:'warn',autoHideMs:3000})
      return
    }
    const detailLines=[h.cause]
    if(h.expected)detailLines.push(`参考预期：${h.expected}`)
    const hudDetail=detailLines.join('\n')
    const shortCallout=h.why
    const hSteps=Array.isArray(h.steps)?h.steps:[]
    if(!hSteps.length){
      hud()?.show({badge:`排查项 · ${h.id}`,step:'仅说明',title:h.title,detail:hudDetail,tone:'active',autoHideMs:6000})
      start.setModelCallout?.({text:shortCallout,tone:'active',durationMs:6000})
      return
    }
    try{
      for(let i=0;i<hSteps.length;i++){
        ctrl.signal.throwIfAborted()
        const step=hSteps[i]
        const stepTag=`${h.id} · ${i+1}/${hSteps.length}`
        const calloutRef=['select','zoom','pcb','schematic'].includes(step.action)?(step.ref||start.getState?.()?.selectedDesignator||null):null
        hud()?.show({badge:`排查 · ${h.id}`,step:stepTag,title:`${h.title} · ${describeStep(step)}`,detail:hudDetail,tone:'active',progress:(i+0.35)/hSteps.length})
        start.setModelCallout?.({ref:calloutRef,text:shortCallout,tone:'active'})
        await apply(step,command,ctrl.signal)
        await waitCameraIdle(start,ctrl.signal)
        if(i<hSteps.length-1)await sleepAbortable(850,ctrl.signal)
      }
      hud()?.show({badge:`已定位 · ${h.id}`,step:`共 ${hSteps.length} 步`,title:h.title,detail:hudDetail,tone:'done',progress:1})
      start.setModelCallout?.({text:shortCallout,tone:'active'})
    }catch(e){
      if(!ctrl.signal.aborted){
        hud()?.show({badge:'定位失败',step:h.id||'排查',title:h.title,detail:`${e.message}\n${hudDetail}`,tone:'error'})
        start.setModelCallout?.({text:e.message,tone:'warn',durationMs:4500})
      }
    }finally{
      if(activeHypCtrl===ctrl)activeHypCtrl=null
    }
  }
  function cancelTask(key){
    const task=pending.get(key)
    if(!task||task.ctrl.signal.aborted||task.finished)return false
    task.ctrl.abort()
    return true
  }
  function run(command,owner=null,id=null,source=owner?'voice':'api'){
    if(typeof command!=='string'||!command.trim()||command.trim().length>1500)throw new TypeError('请输入 1 到 1500 字符的指令')
    command=command.trim()

    const key=crypto.randomUUID(),ctrl=new AbortController()
    const line=document.createElement('div'),headRow=document.createElement('div')
    const srcBadge=document.createElement('span'),cmdEl=document.createElement('span'),metaEl=document.createElement('span')
    const cancel=document.createElement('button'),status=document.createElement('div'),trace=document.createElement('div')
    line.className='hf-job'
    headRow.className='hf-job-head'
    srcBadge.className='hf-job-src'
    srcBadge.textContent=({voice:'语音',text:'直接',api:'接口'})[source]
    cmdEl.className='hf-job-cmd'
    cmdEl.textContent=command
    metaEl.className='hf-job-meta'
    cancel.className='hf-job-cancel'
    cancel.textContent='取消'
    cancel.onclick=()=>cancelTask(key)
    status.className='hf-job-status'
    status.textContent='等待 Agent…'
    trace.className='hf-job-trace'
    headRow.append(srcBadge,cmdEl,metaEl,cancel)
    line.append(headRow,status,trace)
    jobs.prepend(line);jobs.scrollTop=0
    jobsCollapsed=false;syncJobsBar()
    let resolve
    const result=new Promise(r=>{resolve=r})
    const task={ctrl,owner,finished:false}
    pending.set(key,task)
    const record={id:key,source,command,status:'queued',progress:[]}
    records.set(key,record)
    function publish(next){
      record.status=next
      for(const fn of listeners){
        try{fn(structuredClone(record))}catch(err){console.warn('Agent 订阅异常',err)}
      }
    }
    ctrl.signal.addEventListener('abort',()=>{
      status.textContent='正在取消'
      if(record.status==='queued')finish('已取消')
      else publish('cancelling')
    },{once:true})
    const log=text=>{
      if(/已(?:续接|创建)\s*(?:DeepSeek|Codex)\s*会话/.test(String(text)))return
      const row=document.createElement('div')
      row.textContent=(trace.childElementCount+1)+'  '+text
      trace.append(row)
      record.progress.push(text)
      publish(record.status)
      jobs.scrollTop=Math.max(0,line.offsetHeight-jobs.clientHeight)
    }
    tail=tail.catch(err=>console.warn(err)).then(async()=>{
      let done=false
      try{
        ctrl.signal.throwIfAborted()
        const snapshot=context(),start=viewer(),sid=session?await flush():undefined
        let expected=snapshot
        status.textContent='Agent 分析中 ';publish('running')
        const probeKey=p=>{
          const r=p?.red,b=p?.black
          return `${typeof r==='string'?r:(r?.id||r?.ref||'')}|${typeof b==='string'?b:(b?.id||b?.ref||'')}`
        }
        const execute=async plan=>{
          ctrl.signal.throwIfAborted()
          const now=context()
          const isRecord=plan?.action==='note'||plan?.action==='save'
          if(start!==viewer()||(!isRecord&&(expected.selected!==now.selected||probeKey(expected.probes)!==probeKey(now.probes))))
            throw Error('界面选点已改变，已跳过旧操作')
          const result=await apply(plan,command,ctrl.signal)
          await new Promise(resolve=>setTimeout(resolve,80))
          expected=context()
          return result
        }
        const poll=async()=>{
          let ack,seen=0
          while(!done&&!ctrl.signal.aborted){
            await new Promise(resolve=>setTimeout(resolve,300))
            if(done)return
            let step
            try{step=await post('step',{ticket:key,sid,ack},ctrl.signal)}catch{continue}
            if(done)return
            for(const event of (step.progress||[]).slice(seen)){log(event);seen++}
            if(!step.id)continue
            if(step.id===ack?.id||step.plan?.action!=='inspect')continue
            log('Agent 请求 '+step.plan.action+' '+(step.plan.ref||''))
            try{
              const result=await execute(step.plan)
              log(result)
              ack={id:step.id,ok:true,result,ui:inspect()}
            }catch(e){log(e.message);ack={id:step.id,ok:false,error:e.message}}
          }
        }
        const snap=window.__hackflowsCamera?.snapshot?.()
        const response=post('agent',{ticket:key,command,context:snapshot,sid,...(snap?.dataUrl?{snapshot:snap.dataUrl}:{})},ctrl.signal)
        void poll()
        const plan=await response
        done=true
        ctrl.signal.throwIfAborted()
        const steps=plan.steps?.length?plan.steps:plan.action==='none'?[]:[plan]
        const receipts=[]
        if(steps.length)publish('executing')
        let previousProbe
        let failedStep=null
        for(let i=0;i<steps.length;i++){
          const step=steps[i]
          const current=viewer()?.getProbePair?.()
          if(previousProbe && step.action==='probe' && current && current.red===previousProbe.red && current.black===previousProbe.black){
            const [red,black]=step.ref.split(',')
            if((red==='-'||red===current.red)&&(black==='-'||black===current.black))continue
          }
          const stepTitle=describeStep(step)
          const stepTag=steps.length>1?`步骤 ${i+1} / ${steps.length}`:'当前操作'
          const progress=(i+1)/steps.length
          const calloutRef=['select','zoom','pcb','schematic'].includes(step.action)?(step.ref||viewer()?.getState?.()?.selectedDesignator||null):null
          const stepReason=[step.reason?`原因：${step.reason}`:'',step.why?`为什么：${step.why}`:''].filter(Boolean).join(' ｜ ')
          const hudDetail=stepReason||(step.action==='probe'?'表笔从当前位置平滑移动 · 非实测':'')
          const calloutText=stepReason||stepTitle
          status.textContent='执行中 · '+step.action+' '+(step.ref||'')
          hud()?.show({badge:'执行中',step:stepTag,title:stepTitle,detail:hudDetail,tone:'active',progress:(i+0.25)/steps.length})
          if(visualActions.has(step.action))viewer()?.setModelCallout?.({ref:calloutRef,text:calloutText,tone:'active'})
          try{
            const result=await execute(step)
            await waitCameraIdle(viewer(),ctrl.signal)
            previousProbe=step.action==='probe'?viewer()?.getProbePair?.():null
            log(result);receipts.push(result)
            lastReceipts=receipts.slice(-16)
            hud()?.show({badge:'已完成',step:stepTag,title:stepTitle,detail:stepReason?`${stepReason}\n${result}`:result,tone:'done',progress})
            if(visualActions.has(step.action))viewer()?.setModelCallout?.({ref:calloutRef,text:stepReason||result,tone:'active',durationMs:step===steps.at(-1)?3600:0})
            if(step!==steps.at(-1)){
              const dwell=visualActions.has(step.action)?750:220
              await sleepAbortable(dwell,ctrl.signal)
            }
          }catch(e){
            failedStep=e.message
            record.error=e.message
            log('停止 · '+e.message)
            receipts.push('后续操作已停止 · '+e.message)
            lastReceipts=receipts.slice(-16)
            hud()?.show({badge:'已停止',step:stepTag,title:stepTitle,detail:e.message,tone:ctrl.signal.aborted?'warn':'error',progress})
            viewer()?.setModelCallout?.({ref:calloutRef,text:e.message,tone:'warn',durationMs:5000})
            break
          }
        }
        if(steps.length&&!failedStep){
          hud()?.show({badge:'全部完成',step:`共 ${steps.length} 步`,title:plan.reply||receipts.at(-1)||'操作已完成',detail:receipts.at(-1)||'',tone:'done',progress:1,autoHideMs:3600})
        }
        const setActiveHypCard=(id)=>{
          line.querySelectorAll('.hf-hyp-card').forEach(el=>{
            const on=el.dataset.hypId===id
            el.classList.toggle('active',on)
            const cta=el.querySelector('.hf-hyp-cta')
            if(cta)cta.textContent=on?'正在演示':'演示 →'
          })
        }
        const hypotheses=Array.isArray(plan.hypotheses)?plan.hypotheses:[]
        if(hypotheses.length){
          hud()?.showHypotheses(hypotheses,h=>{setActiveHypCard(h.id);void playHypothesis(h,command)})
          if(!steps.length){
            hud()?.show({badge:'请选择排查方向',step:`${hypotheses.length} 种可能`,title:plan.reply||'点击下方选项查看表笔测量方式',detail:'表笔会从当前位置平滑移动，并在模型上方显示出错原因和理由',tone:'active'})
          }
        }
        Object.assign(record,{provider:plan.provider,reply:plan.reply,steps,hypotheses,receipts,suspects:plan.suspects||[],tools:plan.tools||[]})
        finish([plan.reply,...new Set(receipts)].filter(Boolean).join(' · '),plan.thread,plan.tool,plan.resumed)
        if(hypotheses.length){
          const box=document.createElement('div')
          box.className='hf-hyp-grid'
          for(const h of hypotheses){
            const card=document.createElement('button')
            card.type='button'
            card.className='hf-hyp-card'
            card.dataset.hypId=h.id
            const top=document.createElement('div')
            top.className='hf-hyp-top'
            const badge=document.createElement('span')
            badge.className='hf-hyp-badge'
            badge.textContent=h.id
            const title=document.createElement('span')
            title.className='hf-hyp-title'
            title.textContent=h.title
            const cta=document.createElement('span')
            cta.className='hf-hyp-cta'
            cta.textContent='演示 →'
            top.append(badge,title,cta)
            const causeRow=document.createElement('div')
            causeRow.className='hf-hyp-row'
            const causeTxt=document.createElement('span')
            causeTxt.textContent=h.cause
            causeRow.append(causeTxt)
            card.append(top,causeRow)
            card.title=`${h.cause}\n${h.why}${h.expected?'\n参考：'+h.expected:''}`
            card.onclick=()=>{setActiveHypCard(h.id);jobsCollapsed=true;syncJobsBar();void playHypothesis(h,command)}
            box.append(card)
          }
          line.append(box)
        }
        if(plan.photo?.url){
          const wrap=document.createElement('div'),link=document.createElement('a'),img=document.createElement('img')
          wrap.style='padding:4px 0'
          link.href=plan.photo.url;link.target='_blank';link.rel='noopener'
          img.src=plan.photo.url;img.alt='分析抓拍照片'
          img.style='max-width:160px;max-height:96px;border-radius:5px;border:1px solid #355068;display:block'
          link.append(img);wrap.append(link);line.append(wrap)
        }
        for(const item of plan.suspects||[]){
          const row=document.createElement('div'),link=document.createElement('button')
          row.style='color:#ffd188;padding:4px 0'
          link.textContent='疑点 · '+item.ref
          link.className='suspect';link.style='background:#432f18;color:#ffd188;border:1px solid #8c6732;border-radius:5px;padding:3px 8px;cursor:pointer';link.onclick=()=>viewer()?.selectComponent(item.ref,{focus:true,source:'agent-target'})
          row.append(link,' '+item.evidence+'　复测建议 · '+item.next)
          line.append(row)
        }
      }catch(e){if(!task.finished&&!ctrl.signal.aborted)record.error=e.message;finish(ctrl.signal.aborted?'已停止等待':e.message)}
      finally{done=true;pending.delete(key)}
    })
    publish('queued')
    return Object.freeze({id:key,result,cancel:()=>cancelTask(key)})
    function finish(message,thread,tool,resumed){
      if(task.finished)return
      task.finished=true
      Object.assign(record,{message,thread,resumed})
      publish(ctrl.signal.aborted?'cancelled':record.error?'failed':'completed')
      resolve(structuredClone(record))
      pending.delete(key)
      for(const [k,r] of records){
        if(records.size<=60)break
        if(!pending.has(k))records.delete(k)
      }
      cancel.remove()
      status.textContent=message+(tool?' · MCP '+tool:'')
      metaEl.textContent=''
      metaEl.title=''
      if(owner&&call===owner&&owner.channel.readyState==='open')
        owner.channel.send(JSON.stringify({type:'session.commentary.append',event_id:crypto.randomUUID(),delegation_id:id,content:String(message)}))
    }
  }
  const agent=Object.freeze({
    submit:command=>run(command),
    invoke:async command=>run(command).result,
    getTask:key=>structuredClone(records.get(key)??null),
    getContext:()=>structuredClone(context()),
    cancel:cancelTask,
    subscribe(fn){
      if(typeof fn!=='function')throw new TypeError('需要回调函数')
      listeners.add(fn)
      return ()=>listeners.delete(fn)
    }
  })
  window.hackflowsAgent=agent
  dock.querySelector('form').onsubmit=e=>{
    e.preventDefault()
    if(!$('order').value.trim())return
    run($('order').value,null,null,'text')
    $('order').value=''
  }

  function stop(c,label='已结束'){
    if(!c||call!==c)return
    call=null
    clearTimeout(c.timer);clearTimeout(c.deadline)
    c.ctrl.abort()
    for(const task of pending.values())if(task.owner===c)task.ctrl.abort()
    c.track?.stop();c.audio.srcObject=null;c.pc.close()
    mute.disabled=quiet.disabled=true
    mute.textContent='静音';quiet.textContent='关闭声音'
    mic.textContent='开启全双工';state.textContent=label
    $('captions').textContent=''
  }
  mute.onclick=()=>{call.track.enabled=!call.track.enabled;mute.textContent=call.track.enabled?'静音':'恢复麦克风'}
  quiet.onclick=()=>{call.audio.muted=!call.audio.muted;quiet.textContent=call.audio.muted?'恢复声音':'关闭声音'}
  mic.onclick=async()=>{
    if(call)return stop(call)
    const pc=new RTCPeerConnection(),channel=pc.createDataChannel('oai-events')
    const c=call={pc,channel,audio:new Audio(),ctrl:new AbortController()}
    mic.textContent='结束通话';state.textContent='连接中…'
    c.deadline=setTimeout(()=>stop(c,'连接超时'),35000)
    const seen=new Set()
    let input='',output='',delegation,expiry
    function settle(){
      clearTimeout(c.timer)
      if(delegation&&input.trim())c.timer=setTimeout(()=>{
        if(call!==c)return
        clearTimeout(expiry)
        run(input,c,delegation)
        input='';delegation=null
      },700)
    }
    channel.onmessage=e=>{
      if(call!==c)return
      const m=JSON.parse(e.data)
      if(m.type==='session.started'){
        clearTimeout(c.deadline);state.textContent='双工通话中';mute.disabled=quiet.disabled=false
      }else if(m.type==='session.input_transcript.delta'){
        if(!delegation&&output)input=''
        output='';input+=m.delta;settle()
      }else if(m.type==='session.output_transcript.delta')output+=m.delta
      else if(m.type==='session.delegation.created'&&m.delegation.target==='client'&&!seen.has(m.delegation.id)){
        delegation=m.delegation.id;seen.add(delegation)
        clearTimeout(expiry)
        expiry=setTimeout(()=>{delegation=null;input=''},8000)
        settle()
      }else if(m.type==='error'||m.type==='session.ended')return stop(c,m.error?.message||'通话结束')
      $('captions').textContent=[input.slice(-80),output.slice(-90)].filter(Boolean).join('  /  ')
    }
    channel.onclose=()=>stop(c,'连接已关闭')
    pc.onconnectionstatechange=()=>{if(pc.connectionState==='failed')stop(c,'音频连接失败')}
    pc.ontrack=e=>{if(call===c){c.audio.srcObject=new MediaStream([e.track]);c.audio.play().catch(()=>stop(c,'请允许音频播放'))}}
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}})
      const [track]=stream.getAudioTracks()
      if(call!==c)return track.stop()
      c.track=track;track.onended=()=>stop(c,'麦克风已断开')
      pc.addTrack(track,stream)
      await pc.setLocalDescription(await pc.createOffer())
      if(pc.iceGatheringState!=='complete')await new Promise(resolve=>{
        pc.onicegatheringstatechange=()=>{if(pc.iceGatheringState==='complete')resolve()}
        c.ctrl.signal.onabort=resolve
      })
      const {sdp}=await post('live',{sdp:pc.localDescription.sdp},c.ctrl.signal)
      await pc.setRemoteDescription({type:'answer',sdp})
    }catch(e){stop(c,e.message)}
  }
  window.addEventListener('pagehide',()=>stop(call))
  return agent
}
