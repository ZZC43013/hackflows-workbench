import {createEdaClient} from './workbench.mjs';
export const definition={
 name:'eda_locate_component',
 description:'在当前板的原理图或 PCB 选中指定器件，显示周围电路。只接受一个位号，返回实际选中和视野调整结果。',
 parameters:{type:'object',properties:{ref:{type:'string',maxLength:64},target:{type:'string',enum:['current','pcb','schematic']},view:{type:'string',enum:['auto','keep','detail']}},required:['ref'],additionalProperties:false}
};
export function createLocateTool(manifest,base='/api/eda'){
 const client=createEdaClient(manifest,base);
 return async function locate({ref,target='current',view='auto'}){
  if(typeof ref!=='string'||!ref.trim()||ref.length>64)throw Error('需要器件位号');
  const name=ref.trim().toUpperCase();
  const before=await client.status();
  if(!before.online)throw Error('请先打开目标 PCB 或原理图页');
  const request=await client.locate(name,{target,view});
  const id=request.outcome.id;
  const until=Date.now()+(target==='current'?6000:32000);
  while(Date.now()<until){
   const s=await client.status();
   if(!s.online || s.outcome?.id!==id)throw Error('定位回执失效，请检查当前页');
   if(s.outcome.state!=='pending')return {...s.outcome,source:s.source,page:s.page};
   await new Promise(r=>setTimeout(r,80));
  }
  throw Error('未收到定位回执');
 };
}
