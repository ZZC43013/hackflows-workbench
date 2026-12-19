const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
(async()=>{
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader']});
try{
 const page=await browser.newPage();
 page.on('pageerror',e=>console.error(e.message));
 page.on('response',r=>{if(r.status()>=400)console.log(r.status(),r.url())});
 await page.goto('http://127.0.0.1:'+(process.argv[2]||18457)+'/console.html');
 await page.waitForFunction(()=>document.querySelector('#viewer')?.contentWindow?.__hackflowsViewer?.getState()?.modelLoaded===true,null,{timeout:245000});
 const s=await page.evaluate(()=>{
 const w=document.querySelector('#viewer').contentWindow;
 const api=w.__hackflowsViewer;
 api.selectComponent('TP4',{focus:true});
 return {...api.getState(),canvas:w.document.querySelector('canvas')?.width};
 });
 console.log(s);assert.equal(s.componentCount,69);assert.equal(s.selectedDesignator,'TP4');assert.equal(s.activeTab,'3d');assert(s.canvas>0);
}finally{await browser.close()}
})();



