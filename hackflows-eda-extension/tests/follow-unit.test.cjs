const test=require('node:test'),assert=require('node:assert/strict');
test('rapid picks, EDA echo, switched board and detach',async()=>{
 const {followSelection}=await import('../follow-selection.mjs');
 const viewer=new EventTarget(),out=[];
 let ref,version='v1';
 viewer.__hackflowsViewer={getState:()=>({selectedDesignator:ref,edaContext:{version}})};
 const f=followSelection({viewer,delay:5,locate:async(r,o)=>out.push([r,o.view])});
 const pick=(r,source='canvas')=>{ref=r;viewer.dispatchEvent(new CustomEvent('hackflows:selection-change',{detail:{designator:r,source}}))};
 const wait=()=>new Promise(r=>setTimeout(r,25));
 pick('R4');pick('U1');pick('C7');await wait();
 pick('C7','eda');await wait();
 pick('TP4');version='v2';await wait();
 f.destroy();pick('U3');await wait();
 assert.deepEqual(out,[['C7','keep']]);
});
