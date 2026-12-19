// This function also runs in the EDA command space. It must stay self-contained.
function resolveBoard(boards,doc,pages,schematics){
 if(boards.length===1)return boards[0];
 if(doc?.documentType===3)return boards.find(b=>b.uuid===doc.uuid);
 if(doc?.documentType!==1)return;
 const page=pages.find(p=>p.uuid===doc.uuid);
 const owner=schematics.find(s=>s.uuid===page?.parentSchematicUuid)?.parentBoardName;
 const matches=boards.filter(b=>owner && b.parentBoardName===owner);
 if(matches.length===1)return matches[0];
}
const probe=String(resolveBoard)+`
const boards=await eda.dmt_Pcb.getAllPcbsInfo();
const doc=await Promise.race([eda.dmt_SelectControl.getCurrentDocumentInfo().catch(()=>null),new Promise(r=>setTimeout(()=>r(null),1500))]);
const uuid=doc?.parentProjectUuid || boards[0]?.parentProjectUuid;
if(!uuid)return null;
const p=await Promise.race([eda.dmt_Project.getProjectInfo(uuid).catch(()=>null),new Promise(r=>setTimeout(()=>r(null),1800))]) || {uuid,name:boards[0]?.parentBoardName||'当前工程'};
if(!p)return null;
if(doc?.parentProjectUuid && doc.parentProjectUuid!==p.uuid)return null;
const sch=doc?.documentType===1 && boards.length>1;
const b=resolveBoard(boards,doc,sch?await eda.dmt_Schematic.getAllSchematicPagesInfo():[],sch?await eda.dmt_Schematic.getAllSchematicsInfo():[]);
return {project:p.uuid,projectName:p.friendlyName||p.name,pcb:b?.uuid,tab:doc?.tabId,multi:boards.length>1,active:boards.length===1 || (doc?.documentType===3&&doc.uuid===b?.uuid),name:(p.friendlyName||p.name)+' / '+(b?.name||'')};`;
function adapt(script){
 const begin=script.indexOf('// 1. Export Schematics');
 const end=script.indexOf('for (let i = 0; i < pcbs.length;',begin);
 if(begin<0||end<0)throw Error('无法识别导出模板');
 const bulk=script.slice(begin,end).split('// 2. Export PCBs')[0];
 const selected=`
 const boards=await eda.dmt_Pcb.getAllPcbsInfo();
 const pcbs=boards.filter(b=>b.uuid===args.pcb);
 if(pcbs.length!==1)throw Error('板子已变化');
 const multi=boards.length>1;
 let changed=false;
 async function guard(){
  if(!multi)return;
  const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if(changed || d?.uuid!==args.pcb || d.parentProjectUuid!==args.expected){
   changed=true;throw Error('活动 PCB 已切换');
  }
 }
 await guard();
 if(multi){
   const owner=pcbs[0].parentBoardName;
   const sch=await eda.dmt_Schematic.getAllSchematicsInfo();
   const ids=new Set(sch.filter(s=>owner && s.parentBoardName===owner).map(s=>s.uuid));
   manifest.schematics=(await eda.dmt_Schematic.getAllSchematicPagesInfo()).filter(p=>ids.has(p.parentSchematicUuid)).map(({name,uuid},index)=>({name,uuid,index}));
   manifest.boardCount=boards.length;
 }else{
 `+bulk+'\n}\n';
 let tail=script.slice(end)
 .replace('await eda.dmt_EditorControl.openDocument(pcb.uuid)','multi?args.tab:await eda.dmt_EditorControl.openDocument(pcb.uuid)')
 .replace('const pdfFile = await Promise.race','const pdfFile = multi?null:await Promise.race')
 .replace(/await eda\.pcb_([A-Za-z]+)\.([A-Za-z0-9]+)\(/g,'await guarded(eda.pcb_$1,"$2",')
 .replace('const manifestBlob =','await guard(); const manifestBlob =');
 return script.slice(0,begin)+selected+`
 async function guarded(obj,method,...args){
  await guard();
  const value=await obj[method](...args);
  await guard();
  return value;
 }
 `+tail;
}
module.exports={probe,adapt,resolveBoard};



