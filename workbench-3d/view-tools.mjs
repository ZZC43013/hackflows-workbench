import {resolveView} from './resolve-view.mjs'
import {createEdaClient} from '/eda/workbench.mjs'

export function createViewTools(bundle,viewer,client=createEdaClient(bundle.manifest)){
  const components=bundle.pcbs[0].netsData?.components||[]
  let busy=false
  return async function show(views,signal){
    const v=viewer()
    if(!v||busy)throw Error('视图未就绪或正在定位')
    if(!Array.isArray(views)||!views.length||views.length>6)throw Error('视图数量无效')
    views=views.map(item=>resolveView(components,item))
    const check=()=>{
      signal?.throwIfAborted()
      if(viewer()!==v)throw Error('工程已变化')
    }
    async function wait(request,page,expected){
      check()
      const {outcome}=await request()
      const end=Date.now()+(expected==='selected'?31000:5000)
      while(Date.now()<end){
        await new Promise(resolve=>setTimeout(resolve,160))
        check()
        const s=await client.status()
        if(!s.online||s.outcome?.id!==outcome.id)throw Error('回执失效')
        if(s.pending)continue
        if(s.outcome.state!==expected||s.source!==page)throw Error(s.outcome.reason||'页面回执不符')
        return
      }
      throw Error('等待回执超时')
    }
    const tools={
      '3d':({ref,net,pad,camera,dim})=>{
        window.__hackflowsConsole.setViewTab('3d')
        v.selectComponent(ref,{source:'circuit',focus:false,activeNet:net,selectedPad:pad,dim})
        if(camera==='whole')v.setCameraPreset('top')
        const s=v.getState()
        if(s.activeNet!==net||s.selectedPad!==pad)throw Error('3D 选区未生效')
      },
      async eda({surface,ref,net}){
        const s=await client.status()
        if(!s.online||!s.controls||(!s.circuit&&surface==='schematic'))throw Error('嘉立创离线或扩展不支持网络控制')
        if(s.source!==surface||surface==='schematic')
          await wait(()=>client.locate(ref,{target:surface,view:'keep'}),surface,'selected')
        await wait(()=>client.highlightNet(net),surface,'highlighted')
      }
    }
    busy=true
    const results=[]
    try{
      for(const item of views){
        check()
        try{
          await tools[item.surface==='3d'?'3d':'eda'](item)
          results.push(item.surface+' 已高亮 '+item.net)
        }catch(e){check();results.push(item.surface+' '+e.message)}
      }
      return results.join(' · ')
    }finally{busy=false}
  }
}
