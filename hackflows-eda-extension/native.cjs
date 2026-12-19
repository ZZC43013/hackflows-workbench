// Bundled into the extension only. No listeners are registered in CLI loops.
module.exports=function native(eda,context){
 const base='http://127.0.0.1:18459',topic='hf.debug.v1',bus=eda.sys_MessageBus;
 let attached=false,mode='inspect',binding,marked,analysis,runId=0,busy=false;
 const feedback=data=>bus.publish(topic+'.state',data);
 const message=text=>eda.sys_Dialog.showInformationMessage(text,'Hackflows · 实物调试');
 const same=(a,b)=>a&&b&&['project','pcb','page','tab'].every(k=>a[k]===b[k]);
 async function post(route,body={}){
   let r;
   try{r=await eda.sys_ClientUrl.request(base+route,'POST',JSON.stringify(body),{headers:{'Content-Type':'application/json','X-Hackflows':'1'}})}
   catch{throw Error('请先运行扩展目录的 node debug-start.cjs')}
   const result=await r.json().catch(()=>({}));
   if(!r.ok)throw Error(result.error||'服务未就绪 HTTP '+r.status);
   return result;
 }
 async function snapshot(){
   const c=await context(),meta=await post('/api/auto');
   if(!meta.version)throw Error((meta.message||'等待工作台同步')+'，请先打开工作台，完成后点读取当前选区');
   const scope={...c,version:meta.version};
   const {components}=await post('/api/debug/board',scope);
   const sch=c.source==='schematic';
   const items=await (sch?eda.sch_SelectControl:eda.pcb_SelectControl).getAllSelectedPrimitives();
   const selected=items.filter(i=>i.getState_PrimitiveType?.()!=='Attribute');
   const refs=[...new Set(selected.map(i=>i.getState_Designator?.()).filter(Boolean))];
   const nets=[...new Set(selected.map(i=>i.getState_Net?.()).filter(Boolean))];
   if(!same(c,await context()))throw Error('活动页已变化');
   return {scope,components,ref:refs.length===1?refs[0]:null,net:nets.length===1?nets[0]:null,selected};
 }
 async function clean(){
   if(marked!=null){
     const tab=marked;
     if(await eda.dmt_EditorControl.removeIndicatorMarkers(tab))marked=null;
     else throw Error('未能清除临时标记');
   }
 }
 async function draw(c,shapes,color){
   if(!same(c,await context()))throw Error('活动页已变化');
   await clean();
   if(!shapes.length)return;
   if(!await eda.dmt_EditorControl.generateIndicatorMarkers(shapes,color,2,false,c.tab))throw Error('画布不支持临时标记');
   marked=c.tab;
 }
 function digits(text,x,y){
   const segments=[[0,0,6,0],[6,0,6,8],[6,8,6,16],[0,16,6,16],[0,8,0,16],[0,0,0,8],[0,8,6,8]];
   const mask=['012345','12','01643','01623','5612','05623','056234','012','0123456','012356'];
   const result=[];
   const line=(a,b,c,d)=>result.push({type:'line',startX:x+a,startY:y+b,endX:x+c,endY:y+d});
   for(const ch of text){
     if(ch==='.')result.push({type:'circle',x:x+1,y:y+16,r:1});
     else if(ch==='V'){line(0,0,3,16);line(3,16,6,0)}
     else for(const k of ch==='-'?'6':mask[ch])line(...segments[k]);
     x+=ch==='.'?5:10;
   }
   return result;
 }
 async function stopMeter(){
   runId++;
   const b=binding;binding=null;
   if(b){
     await clean();
     await post('/api/debug/meter',{...b,action:'stop'}).catch(()=>{});
     feedback({reading:'已断开',meter:false});
   }
 }
 async function measure(s){
   await stopMeter();
   const wire=s.selected.find(w=>w.getState_PrimitiveType?.()==='Wire');
   const coords=wire?.getState_Line?.();
   if(s.scope.source!=='schematic'||!s.net||!coords||!coords.slice(0,4).every(Number.isFinite)||coords.length<4)throw Error('请在原理图上选中一个有名称的网络导线');
   const [x,y,x2,y2]=coords,token=Date.now().toString(36)+Math.random().toString(36).slice(2);
   const b=binding={...s.scope,net:s.net,token};
   const id=++runId;
   let previous='',first=true;
   feedback({reading:s.net+' · 正在连接 DM40A',meter:true});
   async function poll(){
     if(id!==runId)return;
     try{
       const c=await context();
       if(!same(b,c))throw Error('已切换页面，测量停止');
       const result=await Promise.race([post('/api/debug/meter',{...b,action:first?'start':'read'}),
         new Promise((_,reject)=>setTimeout(()=>reject(Error('仪表通信超时')),2300))]);first=false;
       if(id!==runId)return;
       if(result.error)throw Error(result.error);
       const v=result.sample;
       if(!v || !Number.isFinite(v.volts)||Math.abs(v.volts)>9999||Date.now()-v.timestamp*1000>2500){
         await clean();previous='';
         feedback({reading:result.waiting?'等待仪表连接':'无新鲜电压读数',meter:true});
       }else{
         const value=v.volts.toFixed(3)+'V';
         if(value!==previous){
           await draw(c,digits(value,(x+x2)/2+5,(y+y2)/2-24),{r:0,g:166,b:145,alpha:1});previous=value;
         }
         feedback({reading:b.net+' · '+v.mode+' · '+value,meter:true});
       }
       if(id===runId)setTimeout(poll,500);
     }catch(e){if(id===runId){await stopMeter();feedback({error:e.message})}}
   }
   await poll();
 }
 async function action(op,chosen){
   if(op==='stop')return stopMeter();
   if(op==='clear'){await stopMeter();await clean();feedback({notice:'已清除临时标记'});return}
   if(op==='launch'){
     const current=await context();
     let target=base;
     try{await post('/api/auto')}catch{
       target='http://127.0.0.1:18458';
       const r=await eda.sys_ClientUrl.request(target+'/exports/active/manifest.json','GET');
       const m=await r.json();
       if(!r.ok||m.project?.uuid!==current.project||m.pcbs?.[0]?.uuid!==current.pcb)throw Error('请先启动对应工程的调试服务');
     }
     if(!same(current,await context()))throw Error('已切换工程');
     eda.sys_Window.open(target+'/console.html','_blank');return;
   }
   if(busy)throw Error('上一项操作尚未完成');
   busy=true;
   try{
     const s=await snapshot(),{scope,net,components}=s,ref=chosen||s.ref;
     feedback({scope,ref,net,components});
     if(op==='analyze'){
       if(!ref||!components.some(c=>c.ref===ref))throw Error('请选择一个存在于当前 PCB 的器件');
       feedback({notice:'正在分析 '+ref+' …'});
       const answer=await post('/api/debug/analyze',{...scope,ref,net:binding?.net,token:binding?.token});
       if(!same(scope,await context()))throw Error('已切换页面，分析结果未应用');
       analysis={scope,ref,...answer};feedback({analysis,notice:'AI 推断 · 请核验'});
     }
     if(op==='mark'){
       if(!analysis||analysis.scope.project!==scope.project||analysis.scope.pcb!==scope.pcb||analysis.scope.version!==scope.version)throw Error('请先分析当前工程');
       if(scope.source!=='schematic')throw Error('请打开原理图后再标注');
       const parts=await eda.sch_PrimitiveComponent.getAll(),shapes=[];
       for(const item of analysis.suspects){
         const hits=parts.filter(c=>c.getState_Designator()===item.ref);
         if(hits.length===1){
           const x=hits[0].getState_X(),y=hits[0].getState_Y();
           if(Number.isFinite(x)&&Number.isFinite(y))shapes.push({type:'circle',x,y,r:35});
         }
       }
       if(!shapes.length)throw Error('本页没有可唯一定位的疑点');
       await stopMeter();await draw(scope,shapes,{r:245,g:84,b:45,alpha:1});
       feedback({notice:'已圈出 '+shapes.length+' 处疑点，共 '+analysis.suspects.length+' 处'});
     }
     if(op==='camera')feedback(await post('/api/debug/camera',scope));
     if(op==='measure')await measure(s);
   }finally{busy=false}
 }
 function safe(op,chosen){return action(op,chosen).catch(e=>feedback({error:e.message}))}
 function connect(){
   if(attached)return;
   bus.subscribe(topic+'.command',op=>{
     if(op?.action==='part'&&typeof op.ref==='string')return safe('analyze',op.ref);
     if(op==='ready'){const next=mode;mode='inspect';return safe(next)}
     if(['inspect','measure','analyze','mark','clear','camera','stop','launch'].includes(op))return safe(op);
   });
   attached=true;
 }
 async function open(next='inspect'){
   try{
     connect();mode=next;
     const ok=await eda.sys_IFrame.openIFrame('/debug.html',485,650,'hf-debug',{title:'Hackflows · 实物调试',maximizeButton:true,buttonCallbackFn:button=>{if(button==='close')void stopMeter()}});
     if(!ok){mode='inspect';await eda.sys_IFrame.showIFrame('hf-debug');await safe(next)}
   }catch(e){message(e.message)}
 }
 async function activate(){
   connect();
   for(const [menu,target] of [[eda.sch_RightClickMenu,'symbol'],[eda.pcb_RightClickMenu,'selectComponent']]){
     if(typeof menu?.insertMenuItem!=='function')continue;
     try{await menu.insertMenuItem(target,{id:'hfAnalyze',title:'Hackflows · AI 分析选中器件',registerFn:'analyze'},{mode:'end'})}catch{}
   }
 }
 return {activate,debug:()=>open(),analyze:()=>open('analyze'),launch:()=>action('launch').catch(e=>message(e.message)),
   clearMarks:()=>action('clear').catch(e=>message(e.message)),debugAction:action};
};
