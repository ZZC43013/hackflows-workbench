var edaEsbuildExportName = (() => {
  let generation=0,running=false,message='未连接',receipt;
  const opts=typeof __CLI__!=='undefined'?__CLI__.args?.hfNav:null;
  const client=opts?.client || Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
  const url='http://127.0.0.1:'+(opts?.port===18457?18457:18456)+'/api/eda/sync';
function resolveBoard(boards,doc,pages,schematics){
 if(boards.length===1)return boards[0];
 if(doc?.documentType===3)return boards.find(b=>b.uuid===doc.uuid);
 if(doc?.documentType!==1)return;
 const page=pages.find(p=>p.uuid===doc.uuid);
 const owner=schematics.find(s=>s.uuid===page?.parentSchematicUuid)?.parentBoardName;
 const matches=boards.filter(b=>owner && b.parentBoardName===owner);
 if(matches.length===1)return matches[0];
}
  let cached;
  async function context(){
    const doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
    const project=doc?.parentProjectUuid || (await eda.dmt_Project.getCurrentProjectInfo())?.uuid;
    const sch=doc?.documentType===1;
    if(!doc?.uuid || !project || (!sch && doc.documentType!=null && doc.documentType!==3))throw Error('请打开原理图或 PCB');
    let board;
    if(sch){
      if(cached?.tab===doc.tabId && cached.project===project && cached.until>Date.now())board=cached.board;
      else{
        const boards=await eda.dmt_Pcb.getAllPcbsInfo();
        board=resolveBoard(boards,doc,boards.length>1?await eda.dmt_Schematic.getAllSchematicPagesInfo():[],boards.length>1?await eda.dmt_Schematic.getAllSchematicsInfo():[]);
        if(!board)throw Error('请打开对应 PCB 标签页');
        cached={tab:doc.tabId,project,board,until:Date.now()+3000};
      }
    }
    return {project,pcb:sch?board.uuid:doc.uuid,tab:doc.tabId,page:doc.uuid,source:sch?'schematic':'pcb'};
  }
  const select=c=>c.source==='schematic'?eda.sch_SelectControl:eda.pcb_SelectControl;
  async function send(ctx,selection,ack){
    const r=await eda.sys_ClientUrl.request(url,'POST',JSON.stringify({...ctx,client,worker:opts?.worker,paced:opts?.paced,circuit:1,...selection,controls:1,pads:1,...ack,protocol:3,navigation:1}),
      {headers:{'Content-Type':'application/json','X-Hackflows':'1'}});
    if(!r.ok)throw Error(({409:'工程或页面不匹配',422:'快照中没有该位号',423:'另一窗口已连接'})[r.status]||'HTTP '+r.status);
    return r.json();
  }

  let padCache;
  async function readPad(ctx,item){
    const id=item.getState_PrimitiveId(),pad=String(item.getState_PadNumber()),net=item.getState_Net?.()||null;
    const key=JSON.stringify([ctx.project,ctx.page,id,pad,net]);
    if(padCache?.key===key && padCache.until>Date.now())return padCache.value;
    const api=eda.pcb_PrimitiveComponent;
    const owners=(await api.getAll()).filter(c=>id.startsWith(c.getState_PrimitiveId()));
    for(const owner of owners){
      const pins=await api.getAllPinsByPrimitiveId(owner.getState_PrimitiveId());
      if(pins?.some(p=>p.getState_PrimitiveId()===id)){
        const value={ref:owner.getState_Designator(),pad,net};
        padCache={key,value,until:Date.now()+3000};
        return value;
      }
    }
    return {ref:null,net};
  }
  async function tick(g){
    let ctx=await context();
    const initial=ctx;
    const primitives=async()=>{
      const items=await select(ctx).getAllSelectedPrimitives();
      return ctx.source==='schematic'?items.filter(i=>i.getState_PrimitiveType?.()!=='Attribute'):items;
    };
    const readSelection=async()=> {
      const items=await primitives();
      const refs=items.map(i=>i.getState_Designator?.()?.trim()).filter(Boolean);
      if(refs.length===items.length && refs.length<=64 && new Set(refs).size===refs.length)
        return {ref:refs.length===1?refs[0]:null,refs:refs.sort()};
      if(ctx.source==='pcb' && items.length===1 && items[0].getState_PadNumber?.()!=null)
        return readPad(ctx,items[0]);
      const nets=new Set(items.map(i=>i.getState_Net?.()));
      return {ref:null,net:nets.size===1?items[0].getState_Net?.()||null:null};
    };
    const initialRef=await readSelection();
    const {command,standby,waiting}=await send(ctx,initialRef,receipt);
    if(g!==generation)return;
    message=waiting?'等待工作台导入':standby?'已连接 · 备用通道':'工作台已连接 · '+ctx.source;
    if(!command){receipt=undefined;return standby?{standby:true}:undefined}
    if(receipt?.ack===command.id)return;
    const ack={ack:command.id,ok:false,zoomed:false};
    receipt=ack;
    const live=()=>g===generation && Date.now()<command.expires;
    async function valid(){
      const d=await context();
      return live() && d.tab===ctx.tab && d.page===ctx.page && d.project===initial.project && d.pcb===initial.pcb;
    }
    async function open(page){
      if(!await valid())throw Error('活动页已变化');
      const editor=eda.dmt_EditorControl;
      const tab=await editor.openDocument(page);
      if(!tab)throw Error('页面打开失败');
      await editor.waitForDocumentReady(tab,8000);
      const d=await context();
      if(!live() || d.page!==page || d.project!==initial.project || d.pcb!==initial.pcb)throw Error('目标页已变化');
      ctx=d;
    }
    try{
      if(command.previousNet && ctx.source==='pcb' && typeof command.previousNet==='string'){
        if(!await valid()||!await eda.pcb_Net.unhighlightNet(command.previousNet))throw Error('取消上次高亮失败');
        ack.removedNet=command.previousNet;
      }
      if(command.action){
        if(command.target!=='current'||command.view!=='keep'||!await valid())throw Error('活动页已变化');
        if(ctx.source==='schematic' && ['highlight','unhighlight'].includes(command.action)){
          const net=command.net,sel=select(ctx);
          if(typeof net!=='string'||!net.trim())throw Error('网络名无效');
          if(command.action==='highlight'){
            const wires=(await eda.sch_PrimitiveWire.getAll()).filter(w=>w.getState_Net()===net);
            const ids=wires.map(w=>w.getState_PrimitiveId());
            if(!ids.length||ids.some(i=>!i))throw Error('当前原理图页没有该网络导线');
            if(!await valid())throw Error('活动页已变化');
            await sel.clearSelected();
            if(!await valid()||!await sel.doSelectPrimitives(ids))throw Error('导线选中失败');
            // Selected wire segments can have different IDs from their parent wires.
            const geometry=items=>JSON.stringify(items.map(w=>JSON.stringify([w.getState_Net(),w.getState_Line()])).sort());
            const back=await primitives();
            ack.ok=back.length===wires.length && back.every(w=>w.getState_PrimitiveType()==='Wire') && geometry(back)===geometry(wires);
            if(!ack.ok)ack.reason='导线几何回读不一致';
          }else{
            const selected=await primitives();
            if(!selected.length||!selected.every(w=>w.getState_PrimitiveType()==='Wire' && w.getState_Net()===net))
              throw Error('当前选区不是该网络导线');
            if(!await valid())throw Error('活动页已变化');
            await sel.clearSelected();
            ack.ok=(await primitives()).length===0;
          }
          ack.netApplied=net;ack.netAction=command.action;
        }else if(command.action==='clear'){
          await select(ctx).clearSelected();
          ack.ok=(await select(ctx).getAllSelectedPrimitives_PrimitiveId()).length===0;
        }else if(command.action==='pad'){
          if(ctx.source!=='pcb'||!command.ref||!command.pad)throw Error('需要 PCB 焊盘');
          const api=eda.pcb_PrimitiveComponent;
          const hits=(await api.getAll()).filter(c=>c.getState_Designator()===command.ref);
          if(hits.length!==1)throw Error('位号缺失或重复');
          const pins=await api.getAllPinsByPrimitiveId(hits[0].getState_PrimitiveId());
          const matches=pins?.filter(p=>String(p.getState_PadNumber())===command.pad);
          if(matches?.length!==1 || (matches[0].getState_Net()||null)!==command.net)throw Error('焊盘或网络不匹配');
          const id=matches[0].getState_PrimitiveId(),sel=select(ctx);
          if(!id||!await valid())throw Error('活动页已变化');
          await sel.clearSelected();
          if(!await valid()||!await sel.doSelectPrimitives([id]))throw Error('焊盘选中失败');
          const ids=await sel.getAllSelectedPrimitives_PrimitiveId();
          ack.ok=ids.length===1 && ids[0]===id;
        }else if(command.action==='multi'){
          const refs=command.refs;
          if(!Array.isArray(refs)||refs.length<2||refs.length>64||new Set(refs).size!==refs.length)throw Error('位号列表无效');
          const api=ctx.source==='pcb'?eda.pcb_PrimitiveComponent:eda.sch_PrimitiveComponent;
          const all=await api.getAll();
          const ids=refs.map(ref=>{
            const hits=all.filter(c=>c.getState_Designator()===ref);
            if(!ref||hits.length!==1)throw Error('当前页缺失或重复位号 '+ref);
            return hits[0].getState_PrimitiveId();
          });
          if(ids.some(id=>!id)||new Set(ids).size!==ids.length||!await valid())throw Error('目标无效');
          const sel=select(ctx);
          await sel.clearSelected();
          if(!await valid()||!await sel.doSelectPrimitives(ids))throw Error('选中失败');
          const actual=await sel.getAllSelectedPrimitives_PrimitiveId();
          ack.ok=actual.length===ids.length && ids.every(id=>actual.includes(id));
        }else{
          const net=command.net;
          if(ctx.source!=='pcb'||typeof net!=='string'||!net.trim()||!['highlight','unhighlight'].includes(command.action))throw Error('网络命令无效');
          ack.ok=(command.action==='highlight'?await eda.pcb_Net.highlightNet(net):await eda.pcb_Net.unhighlightNet(net))===true;
          ack.netApplied=net;ack.netAction=command.action;
        }
      }else{
      // Preserve an already correct selection without clearing it or moving the camera.
      if(command.target==='current' && command.view==='keep' && !initialRef.pad && initialRef.ref===command.ref){
        const currentRef=await readSelection();
        if(!await valid())return;
        ack.ok=!currentRef.pad && currentRef.ref===command.ref;
        if(!ack.ok)ack.reason='选择已变化';
        await send(ctx,currentRef,ack);
        return ack;
      }
      const pages=command.target==='pcb'?[initial.pcb]:command.target==='schematic'?
        [...new Set([...(initial.source==='schematic'?[initial.page]:[]),...(command.pages||[])])]:[initial.page];
      let target;
      for(const page of pages){
        if(ctx.page!==page)await open(page);
        const api=ctx.source==='schematic'?eda.sch_PrimitiveComponent:eda.pcb_PrimitiveComponent;
        const hits=(await api.getAll()).filter(c=>c.getState_Designator()===command.ref);
        if(hits.length>1)throw Error('当前页同位号不唯一');
        if(hits.length===1){target=hits[0];break}
      }
      if(!target){
        if(ctx.page!==initial.page)await open(initial.page);
        throw Error('目标页没有该器件');
      }
      const id=target.getState_PrimitiveId(),sel=select(ctx);
      if(!id || !await valid())return;
      await sel.clearSelected();
      if(!await valid() || !await sel.doSelectPrimitives([id]))throw Error('选中失败');
      const ids=await sel.getAllSelectedPrimitives_PrimitiveId();
      ack.ok=ids.length===1 && ids[0]===id && await valid();
      if(ack.ok && command.view!=='keep'){
        const x=target.getState_X?.(),y=target.getState_Y?.();
        const half=ctx.source==='schematic'?300:950;
        try{
          if(ctx.source==='pcb' && command.view!=='detail' && eda.pcb_Document?.zoomToBoardOutline)
            ack.zoomed=!!await eda.pcb_Document.zoomToBoardOutline();
          else if(Number.isFinite(x)&&Number.isFinite(y))
            ack.zoomed=!!await eda.dmt_EditorControl.zoomToRegion(x-half,x+half,y+half*0.72,y-half*0.72,ctx.tab);
        }catch{}
      }
      }
    }catch(e){ack.reason=String(e.message).slice(0,64)}
    if(await valid())await send(ctx,await readSelection(),ack);
    return ack;
  }
  function status(){eda.sys_Dialog.showInformationMessage(message,'Hackflows Bridge')}
  function stop(){running=false;generation++;message='已断开'}
  async function start(){
    if(running)return status();
    running=true;
    const g=++generation;
    async function poll(){
      if(g!==generation)return;
      try{await tick(g)}catch(e){if(g===generation)message='未同步 · '+e.message}
      if(g===generation)setTimeout(poll,100);
    }
    await poll();
    if(g===generation)status();
  }
  async function launch(){
    try{
      const before=await context();
      const clients=[[3488,'/live/'],[18459,'/console.html'],[18458,'/console.html']];
      for(const [port,page] of clients){
        const origin='http://127.0.0.1:'+port;
        try{
          const r=await eda.sys_ClientUrl.request(origin+'/api/auto','POST','{}',
            {headers:{'Content-Type':'application/json','X-Hackflows':'1'}});
          if(!r.ok)continue;
          const meta=await r.json();
          if(typeof meta.message!=='string'&&!meta.version)continue;
        }catch{continue}
        const now=await context();
        if(['project','pcb','page','tab'].some(k=>now[k]!==before[k]))throw Error('当前页面已切换，请重新打开工作台');
        eda.sys_Window.open(origin+page,'_blank');
        return;
      }
      throw Error('请先启动工作台服务，再从此处打开');
    }catch(e){eda.sys_Dialog.showInformationMessage(e.message,'Hackflows')}
  }
  return {activate(){},launch,start,stop,status,syncOnce:()=>tick(generation)};
})();
