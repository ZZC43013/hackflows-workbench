const {chromium}=require('playwright-core'),assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader']});
 try{
 const page=await browser.newPage({viewport:{width:1500,height:920}});
 await page.route('**/app.js*',async r=>{
 const resp=await r.fetch();
 await r.fulfill({response:resp,body:await resp.text()+`
 window.hfXY=ref=>{
 const c=state.catalog.get(ref),p=state.modelGroup.localToWorld(new THREE.Vector3(c.x,c.y,1)).project(state.three.camera);
 const b=state.three.renderer.domElement.getBoundingClientRect();
 return [b.left+(p.x+1)*b.width/2,b.top+(1-p.y)*b.height/2];
 };`});
 });
 const url='http://127.0.0.1:18457';
 const commands=[];
 page.on('pageerror',e=>console.log('JS',e.message));
 page.on('request',r=>{if(r.url().endsWith('/eda/locate'))commands.push(r.postDataJSON())});
 await page.goto(url+'/console.html');
 await page.waitForFunction(()=>document.querySelector('#viewer').contentWindow?.__hackflowsViewer?.getState().modelLoaded,null,{timeout:12000});
 await page.waitForTimeout(1000);
 const state=()=>page.evaluate(()=>document.querySelector('#viewer').contentWindow.__hackflowsViewer.getState());
 const xy=ref=>page.evaluate(r=>{const f=document.querySelector('#viewer'),[x,y]=f.contentWindow.hfXY(r),b=f.getBoundingClientRect();return [x+b.left,y+b.top]},ref);
 const before=await state(),ref=before.selectedDesignator==='U1'?'U3':'U1';
 const status=async()=>await (await fetch(url+'/api/eda/status',{method:'POST',headers:{'X-Hackflows':'1','Content-Type':'application/json'},body:JSON.stringify(before.edaContext)})).json();
 async function check(source,ref,ms=12000){
  const end=Date.now()+ms;
  while(Date.now()<end){
   const s=await status();
   if(s.outcome?.state==='selected' && s.event?.ref===ref && s.source===source)return s;
   await page.waitForTimeout(100);
  }
  throw Error(JSON.stringify({s:await status(),view:await state(),commands}));
 }
 await page.mouse.click(...await xy(ref));
 const first=await check('pcb',ref,4000);
 assert.equal(first.outcome.zoomed,false);
 await page.waitForTimeout(400);
 assert.equal(commands.length,1);assert.deepEqual((await state()).cameraPose,before.cameraPose);
 console.log('one click ->',first.event);
 await page.click('#hf-sch');await check('schematic',ref,28000);
 console.log('switched to schematic');
 await page.click('#hf-pcb');await check('pcb',ref,28000);
 console.log('switched to pcb');
 await page.uncheck('#hf-follow');
 const alt=ref==='U1'?'U3':'U1';
 await page.mouse.click(...await xy(alt));await page.waitForTimeout(600);
 assert.equal(commands.length,3);assert.equal((await status()).event.ref,ref);
 console.log('PASS no echo, keep view, follow off');
 }finally{await browser.close()}
})();

