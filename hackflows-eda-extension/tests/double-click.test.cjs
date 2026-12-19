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
 await page.goto((process.env.HF_UI_URL||'http://127.0.0.1:18458')+'/?embed=1');
 await page.waitForFunction(()=>window.__hackflowsViewer?.getState().modelLoaded,null,{timeout:9000});
 await page.waitForTimeout(500);
 const state=()=>page.evaluate(()=>window.__hackflowsViewer.getState());
 const xy=()=>page.evaluate(()=>window.hfXY('U1'));
 const before=(await state()).cameraPose;
 await page.mouse.click(...await xy());
 assert.equal((await state()).selectedDesignator,'U1');
 assert.deepEqual((await state()).cameraPose,before);
 await page.mouse.dblclick(...await xy());
 await page.waitForTimeout(300);
 assert.notDeepEqual((await state()).cameraPose,before);
 await page.mouse.dblclick(...await xy());
 await page.waitForTimeout(300);
 assert.deepEqual((await state()).cameraPose,before);
 assert.equal((await state()).selectedDesignator,'U1');
 console.log('PASS U1 single, double zoom, double restore');
 }finally{await browser.close()}
})();

