const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const Zip=require('../../viewer-prototype/node_modules/adm-zip');
const zip=new Zip(require('node:path').join(__dirname,'../Hackflows-Bridge.eext'));
test('extension menu registration and scoped launch',async()=>{
 const callbacks={},menus=[],opened=[];
 const menu={insertMenuItem:(target,item)=>menus.push([target,item.registerFn])};
 const eda={sys_MessageBus:{subscribe:(topic,f)=>callbacks[topic]=f},sch_RightClickMenu:menu,pcb_RightClickMenu:menu,
   sys_Window:{open:url=>opened.push(url)},sys_ClientUrl:{request:async()=>({ok:true,json:async()=>({})})},
   dmt_SelectControl:{getCurrentDocumentInfo:async()=>({documentType:3,uuid:'board',parentProjectUuid:'project',tabId:'tab'})}};
 const api=vm.runInNewContext(zip.readAsText('dist/index.js')+';edaEsbuildExportName',{eda});
 await api.activate();await api.launch();
 assert.deepEqual(menus,[['symbol','analyze'],['selectComponent','analyze']]);
 assert.deepEqual(opened,['http://127.0.0.1:18459/console.html']);
 const manifest=JSON.parse(zip.readAsText('extension.json'));
 for(const groups of Object.values(manifest.headerMenus))for(const g of groups)for(const item of g.menuItems)
   assert.equal(typeof api[item.registerFn],'function');
});
test('bundled panel, component context action, local calibration and AI text',async t=>{
 const browser=await require('playwright-core').chromium.launch({channel:'chrome',args:['--disable-gpu']});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:485,height:650}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.evaluate(()=>{
   window.requests=[];window.eda={sys_MessageBus:{subscribe:(topic,f)=>window.updateState=f,publish:(topic,d)=>requests.push(d)}};
 });
 await page.setContent(zip.readAsText('debug.html'));
 await page.evaluate(()=>window.updateState({scope:{project:'p',pcb:'b',version:'1'},ref:'U1',components:[[0,0],[1,0],[1,1],[0,1]].map(([x,y],i)=>({x,y,ref:'U'+(i+1)}))}));
 await page.click('summary');await page.locator('#parts button').nth(1).click({button:'right'});await page.click('#partAI');
 assert.deepEqual(await page.evaluate(()=>requests.at(-1)),{action:'part',ref:'U2'});
 await page.evaluate(()=>{
   const c=document.createElement('canvas');c.width=640;c.height=420;
   window.updateState({analysis:{ref:'U1',summary:'<b>test</b>',suspects:[{ref:'U2',reason:'test'}]},frame:{image:c.toDataURL('image/jpeg'),points:[]}});
 });
 assert.equal(await page.locator('#answer b').count(),0);
 const canvas=page.locator('canvas');await canvas.waitFor({state:'visible',timeout:3000});
 for(const [i,[x,y]] of [[22,20],[330,20],[330,185],[22,185]].entries()){
   await page.selectOption('#anchor','U'+(i+1));await canvas.click({position:{x,y}});
 }
 assert.match(await page.locator('#guide').textContent(),/已标定/);assert.deepEqual(errors,[]);
});
