const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
(async()=>{
const url='http://127.0.0.1:18457';
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader']});
try{
 const page=await browser.newPage();
 page.on('pageerror',e=>console.error(e.message));
 await page.goto(url+'/console.html');
 const check=async ref=>page.waitForFunction(r=>{
 const api=document.querySelector('#viewer')?.contentWindow?.__hackflowsViewer;
 const s=api?.getState();
 return s?.modelLoaded && s.activeTab==='3d' && s.selectedDesignator===r;
 },ref,{timeout:10000});
 await check(process.argv[2]||'C7');
 const m=await (await fetch(url+'/exports/active/manifest.json')).json();
 const locate=(await import('../agent-tool.mjs')).createLocateTool(m,url+'/api/eda');
 const target=process.argv[3]||'U1';
 const result=await locate({ref:target});
 console.log(result);assert.equal(result.state,'selected');assert.equal(result.zoomed,true);
 await check(target);
 console.log('PASS 3D selection + agent + EDA ack');
}finally{await browser.close()}
})();

