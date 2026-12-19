// Bind once per viewer document. Only user-originated picks can issue commands.
export function followSelection({viewer,enabled=()=>true,locate,onError=console.error,delay=90}){
 let timer,latest,pending=false,closed=false;
 function cancel(){clearTimeout(timer);latest=null}
 async function flush(){
  if(closed||pending||!latest)return;
  const job=latest;
  latest=null;
  const state=viewer.__hackflowsViewer?.getState();
  if(!enabled()||state?.selectedDesignator!==job.ref || state?.edaContext?.version!==job.version)return;
  pending=true;
  try{await locate(job.ref,{target:'current',view:'keep'})}
  catch(error){if(!closed)onError(error)}
  finally{pending=false;if(latest)void flush()}
 }
 function pick({detail}){
  if(!enabled()||!['canvas','search','voice'].includes(detail?.source))return;
  cancel();
  if(!detail.designator)return;
  latest={ref:detail.designator,version:viewer.__hackflowsViewer?.getState()?.edaContext?.version};
  timer=setTimeout(flush,delay);
 }
 viewer.addEventListener('hackflows:selection-change',pick);
 return {cancel,destroy(){closed=true;cancel();viewer.removeEventListener('hackflows:selection-change',pick)}};
}
