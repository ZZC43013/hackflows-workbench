const fs=require('node:fs'),path=require('node:path');
const exec=require('node:util').promisify(require('node:child_process').execFile);
const {postProcessExports,DEFAULT_CLI_PATH}=require('../viewer-prototype/cli-exporter');
const src=path.resolve(__dirname,'../viewer-prototype');
async function cli(...args){
 const {stdout}=await exec(DEFAULT_CLI_PATH,args,{windowsHide:true,timeout:260000,maxBuffer:8e6});
 const r=JSON.parse(stdout); if(!r.ok)throw Error(r.error?.message||'CLI 失败');return r.value;
}
const {probe,adapt}=require('./boards.cjs');
const navigation=fs.readFileSync(path.join(__dirname,'index.js'),'utf8');
const script=fs.readFileSync(path.join(src,'eda-scripts/export-all.js'),'utf8')
 .replace(/await eda\.pcb_ManufactureData\.getPdfFile\(([^;]+)\);/,"await Promise.race([eda.pcb_ManufactureData.getPdfFile($1),new Promise((_,reject)=>setTimeout(()=>reject(Error('PDF 等待超时')),12000))]);")
 .replace('const manifest = {',`if(projectInfo.uuid!==args.expected) throw Error('工程已切换');
 const manifest = {`)
 .replaceAll('const tabId = await eda.dmt_EditorControl.openDocument',`if((await eda.dmt_Project.getCurrentProjectInfo())?.uuid!==args.expected)throw Error('工程已切换');
 const tabId = await eda.dmt_EditorControl.openDocument`);
const exportScript=script
 .replace('await eda.dmt_Project.waitForReady(30000).catch(() => false);','')
 .replace('const projectInfo = await eda.dmt_Project.getCurrentProjectInfo();',"const projectInfo = {uuid:(await eda.dmt_SelectControl.getCurrentDocumentInfo())?.parentProjectUuid,name:args.projectName};")
 .replaceAll('(await eda.dmt_Project.getCurrentProjectInfo())?.uuid','(await eda.dmt_SelectControl.getCurrentDocumentInfo())?.parentProjectUuid');
function install(app,root,{session,always=false,workbench=false,prepareBoard}={}){
 const base=path.dirname(root);
 const workerId=require('node:crypto').randomUUID();
 const watching=()=>always||Date.now()-last<7000||!!app.locals.hasEdaViewers?.();
 let paced=false;
 const nav=sid=>({paced,client:'watch-'+sid,port:session?18457:18456,worker:session?undefined:workerId});
 async function acquire(sid){
   if(session)return true;
   try{
     const response=await fetch('http://127.0.0.1:18456/api/eda/worker',{
       method:'POST',headers:{'Content-Type':'application/json','X-Hackflows':'1'},
       body:JSON.stringify(nav(sid)),signal:AbortSignal.timeout(900)
     });
     // Older standalone bridges do not expose the worker route.
     if(response.status===404)return true;
     if(!response.ok)return false;
     const result=await response.json();
     paced=result.paced===true;
     return result.granted===true;
   }catch{return false}
 }
 fs.writeFileSync(path.join(base,'probe.js'),navigation+`
 if(__CLI__.args?.hfNav?.fallback)try{await Promise.race([edaEsbuildExportName.syncOnce(),new Promise(r=>setTimeout(r,2000))])}catch{}
 `+probe);
 fs.writeFileSync(path.join(base,'fast.js'),navigation+`
 const end=Date.now()+150000;
 while(Date.now()<end){
  try{if((await edaEsbuildExportName.syncOnce())?.standby)break}catch(e){break}
  if(!__CLI__.args?.hfNav?.paced)await new Promise(r=>setTimeout(r,85));
 }
 return true;`);
 let worker=false;
 async function follow(sid){
  if(worker || !watching() || !status.version)return;
  worker=true;
  if(!await acquire(sid)||!watching()||!status.version){worker=false;return}
  const renew=setInterval(()=>{if(watching() && key.startsWith(sid+'/') && status.version)void acquire(sid)},1500);
  invoke(sid,'fast',{hfNav:nav(sid)})
    .catch(()=>{}).finally(()=>{clearInterval(renew);worker=false; if(key.startsWith(sid+'/') && status.version)setTimeout(()=>{if(Date.now()-(app.locals.lastEdaSync||0)>800)follow(sid)},900)});
 }
 // Keep the optional, slow PCB print job off the interactive model export path.
 const interactive=exportScript.replace(/const pdfFile = await Promise\.race[^\n]+/,'const pdfFile = null;');
 fs.writeFileSync(path.join(base,'export.js'),adapt(workbench?interactive:exportScript));
 app.locals.hfWatching=()=>!!status.version && watching();
 const cache=new Map();
 const active=path.join(root,'active');
 let current='';
 function publish(dir,id){
   const old=path.join(base,'cache-'+require('node:crypto').randomUUID());
   if(fs.existsSync(active))fs.renameSync(active,old);
   try{fs.renameSync(dir,active)}catch(e){if(fs.existsSync(old))fs.renameSync(old,active);throw e}
   if(current && current!==id && fs.existsSync(old))cache.set(current,old);
   current=id;cache.delete(id);
 }
 let loadingDir; let status={message:'等待选择 PCB'}, key='', last=0, busy=false, retry=false;
 function cachedManifest(){
   try{
     const file=path.join(root,'active','manifest.json');
     if(!fs.existsSync(file))return null;
     const m=JSON.parse(fs.readFileSync(file,'utf8'));
     return m?.exportedAt&&m?.project?.uuid&&m?.pcbs?.[0]?.uuid?m:null;
   }catch{return null}
 }
 const invoke=(sid,name,args={})=>cli('invoke','--session',sid,'--code-file',path.join(base,name+'.js'),'--args',JSON.stringify(args),'--timeout',name==='probe'?'10000':'240000');
 async function check(){
  if(busy || !watching())return;
  // A recent, scope-checked heartbeat already confirms the active board.
  if(!retry && key && status.version && Date.now()-(app.locals.lastEdaSync||0)<1800)return;
  busy=true;
  try{
   let sid=session;
   if(!sid){
    const sessions=(await cli('session','list')).filter(s=>s.status==='alive' && !s.headless && s.origin==='user');
    if(sessions.length!==1){
      const cached=cachedManifest();
      if(cached){key='';status={message:(sessions.length?'请只保留一个嘉立创工程窗口':'等待打开嘉立创工程')+' · 已加载本地缓存快照',version:cached.exportedAt,errors:cached.errors};return}
      key='';status={message:sessions.length?'请只保留一个嘉立创工程窗口':'等待打开嘉立创工程'};return
    }
    sid=sessions[0].sessionId;
   }
   const fallback=!!status.version && Date.now()-(app.locals.lastEdaSync||0)>1800 && await acquire(sid);
   const p=await invoke(sid,'probe',{hfNav:{...nav(sid),fallback}});
   if(!p?.pcb){key='';status={message:'请打开目标 PCB 标签页'};return}
   const id=[sid,p.project,p.pcb].join('/');
      if(!key && !retry && (workbench || process.env.HF_RESUME===sid)){
     delete process.env.HF_RESUME;
     const file=path.join(root,'active','manifest.json');
     try{
       if(fs.existsSync(file)){
         const m=JSON.parse(fs.readFileSync(file,'utf8'));
         if(m?.project?.uuid===p.project && m?.pcbs?.[0]?.uuid===p.pcb && m.exportedAt){
           current=id;key=id;status={message:p.name+' · 已复用缓存快照',version:m.exportedAt,errors:m.errors};follow(sid);return;
         }
       }
     }catch{}
   }
   if(key===id && !retry && status.version){if(fallback || !worker && !app.locals.lastEdaSync)follow(sid);return;}
   if(!retry && (current===id || cache.has(id))){
    if(current!==id)publish(cache.get(id),id);
    const saved=JSON.parse(fs.readFileSync(path.join(active,'manifest.json'),'utf8'));
    key=id;status={message:p.name+' · 缓存',version:saved.exportedAt,errors:saved.errors};follow(sid);return;
   }
   if(p.multi && !p.active){key='';status={message:'请先打开 '+p.name+' 的 PCB 页'};return}
   key=id;retry=false;
   status={message:'正在导出 '+p.name,busy:true};
   const stage=fs.mkdtempSync(path.join(base,'stage-'));
   loadingDir=stage;const opts={outDir:stage.replaceAll('\\','/'),expected:p.project,projectName:p.projectName,pcb:p.pcb,tab:p.tab,includeStep:!workbench,includeIbom:!workbench&&!p.multi};
   const m=await invoke(sid,'export',opts);
   const b=m.pcbs[0];
   if(m.project.uuid!==p.project||m.pcbs.length!==1||b.uuid!==p.pcb)throw Error('工程已变化');
   status.message='校验网表与模型';
   if(prepareBoard) prepareBoard(m,stage);
   for(const item of [b.bomCsv,b.pnpCsv,b.netsJson,b.model3dObj]){
    if(!item?.name || !fs.statSync(path.join(stage,item.name)).size)throw Error('缺少 '+(['BOM','坐标','网表','OBJ'][[b.bomCsv,b.pnpCsv,b.netsJson,b.model3dObj].indexOf(item)])+'，请重新同步');
   }
   const n=JSON.parse(fs.readFileSync(path.join(stage,b.netsJson.name)));
   if(!n.componentCount||n.componentCount!==n.components.length||n.pcbName!==b.name||
      new Set(n.components.map(c=>c.designator)).size!==n.componentCount)throw Error('网表校验失败');
   if(fs.readFileSync(path.join(stage,b.model3dObj.name)).subarray(0,2).toString()==='PK'&&!b.model3dObj.name.endsWith('.zip')){
     fs.copyFileSync(path.join(stage,b.model3dObj.name),path.join(stage,'assembly.zip'));
     b.model3dObj.name='assembly.zip';
   }
   await postProcessExports(stage,m,()=>{});
   if(!b.model3dExtracted?.obj || !fs.statSync(path.join(stage,b.model3dExtracted.obj)).size)throw Error('OBJ 解包失败');
   const after=await invoke(sid,'probe',{hfNav:{client:'watch-'+sid,port:session?18457:18456}});
   if(after?.project!==p.project||after.pcb!==p.pcb){key='';status={message:'正在切换板子'};return}
   const dest=path.join(root,'active');
      const fixed=JSON.stringify(m,null,2).replaceAll(stage.replaceAll('\\','/'),dest.replaceAll('\\','/'));
   fs.writeFileSync(path.join(stage,'manifest.json'),fixed);
   publish(stage,id);
   status={message:p.name+' · '+n.componentCount+' 个器件',version:m.exportedAt,errors:m.errors};
   follow(sid);console.log('READY',status);
  }catch(e){
    const errText=(e.stderr||e.stdout||e.message).slice(-220);
    const cached=status.version?null:cachedManifest();
    if(status.version){
      // Keep the active 3D board alive during transient LCEDA renderer timeouts.
      status={...status,message:status.message.replace(/ · 重连中$/,'')+' · 重连中',error:errText};
    }else if(cached){
      key='';
      status={message:(cached.project.name||'当前工程')+' / '+(cached.pcbs[0].name||'')+' · 已加载本地缓存快照（等待嘉立创响应）',version:cached.exportedAt,errors:cached.errors,error:errText};
    }else{
      key='';
      status={message:'同步失败，请重试',error:errText};
    }
    console.error(status);
  }
  finally{busy=false}
 }
 app.post('/api/auto',(req,res)=>{
  if(req.get('X-Hackflows')!=='1'||!['localhost','127.0.0.1'].includes(req.hostname)||
    (req.get('Origin') && req.get('Origin')!=='http://'+req.get('Host')))return res.sendStatus(403);
  last=Date.now();if(req.body?.refresh===true&&!busy)retry=true;
    if(status.busy && loadingDir && fs.existsSync(loadingDir)){
    const list=fs.readdirSync(loadingDir);
    const step=list.some(n=>n.includes('3d_obj'))?'STEP':list.some(n=>n.endsWith('_nets.json'))?'3D 模型':list.some(n=>n.includes('ibom'))?'PCB 与网表':list.some(n=>n.startsWith('sch_'))?'交互式 BOM':'工程数据';
    return res.json({...status,message:status.message+' · '+step+' · 已生成 '+list.length+' 项'});
  }
  res.json(status);
 });
 setInterval(check,3500); if(always||workbench)check();
}
module.exports=install;





