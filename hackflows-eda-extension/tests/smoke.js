const {chromium}=require('playwright-core');
const assert=require('node:assert/strict'), vm=require('node:vm'), fs=require('node:fs');
const base=process.env.HF_UI_URL||'http://127.0.0.1:18458';
const m=require('../../viewer-prototype/exports/hackflows/manifest.json');
const scope={project:m.project.uuid,pcb:m.pcbs[0].uuid,version:m.exportedAt};
const zip=new (require('../../viewer-prototype/node_modules/adm-zip'))(__dirname+'/../Hackflows-Bridge.eext');
let ref='TP4', poll, zoom;
const comp=id=>({getState_X:()=>50,getState_Y:()=>20,getState_Designator:()=>id,getState_PrimitiveId:()=>id+'-id'});
const eda={
 dmt_SelectControl:{getCurrentDocumentInfo:()=>({parentProjectUuid:scope.project,uuid:scope.pcb,tabId:'test'})},
 pcb_SelectControl:{getAllSelectedPrimitives_PrimitiveId:()=>[ref+"-id"],getAllSelectedPrimitives:()=>[comp(ref)],clearSelected:()=>true,doSelectPrimitives:ids=>{ref=ids[0].split('-')[0];return true}},
 pcb_PrimitiveComponent:{getAll:()=>[comp('U1'),comp('TP4')]},
 dmt_EditorControl:{zoomToRegion:(l,r,t,b,id)=>zoom=id},
 sys_Dialog:{showInformationMessage:console.log},
 sys_ClientUrl:{request:(url,method,body,{headers})=>fetch(url,{method,body,headers})}
};
const ext=vm.runInNewContext(zip.readAsText('dist/index.js')+';edaEsbuildExportName',{eda,setTimeout:fn=>poll=fn});
const post=(op,b)=>fetch((op==='sync'?'http://127.0.0.1:18456':base)+'/api/eda/'+op,{method:'POST',headers:{'X-Hackflows':'1','Content-Type':'application/json'},body:JSON.stringify({...scope,...b})});
(async()=>{
 const child=require('node:child_process').spawn(process.execPath,[__dirname+'/../preview.js'],{stdio:['ignore','pipe','inherit']});
 let browser;
 try{
 await new Promise((resolve,reject)=>{child.stdout.on('data',b=>{console.log(String(b));if(String(b).includes('running at'))resolve()});child.on('exit',()=>reject(Error('preview stopped')))});
 assert.equal((await post('sync',{project:'wrong'})).status,409);
 assert.equal((await post('sync',{client:'test',ref:'FAKE'})).status,422);
 assert.equal((await post('status',{version:'old'})).status,409);
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader']});
 const page=await browser.newPage();
 page.on('pageerror',e=>console.error(e.message));
 page.on('response',r=>{if(r.status()>=400)console.log(r.status(),r.url())});
 await page.goto(base+'/console.html');
 const state=()=>page.evaluate(()=>document.querySelector('iframe').contentWindow.__hackflowsViewer?.getState());
 await page.waitForFunction(()=>document.querySelector('iframe').contentWindow.__hackflowsViewer?.getState().componentCount>0,null,{timeout:12000});
 console.log(await state());
 await ext.start();
 await page.waitForFunction(()=>document.getElementById('ref').value==='TP4',null,{timeout:3500});
 await page.evaluate(()=>{document.querySelector('iframe').contentWindow.__hackflowsViewer.selectComponent('U1')});
 await page.locator('header button').click({timeout:3000});
 await page.waitForFunction(()=>document.querySelector('header span').innerText.includes('定位中'),null,{timeout:2000});
 await poll(); await poll();
 assert.equal(ref,'U1');assert.equal(zoom,'test');
 assert.equal((await (await post('status',{})).json()).result,'已定位 U1');
 await post('locate',{ref:'TP4'});
 await new Promise(r=>setTimeout(r,4200));
 await poll(); assert.equal(ref,'U1');
 ext.stop();
 await page.waitForFunction(()=>document.querySelector('header span').innerText.includes('离线'),null,{timeout:6500});
 assert.equal((await post('locate',{ref:'TP4'})).status,409);
 console.log('PASS scope, TP4 -> workbench, U1 -> mock EDA, expiry, offline');
 } finally { child.kill(); await browser?.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});

