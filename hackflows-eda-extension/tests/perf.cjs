const {chromium}=require('playwright-core'),fs=require('fs'),assert=require('assert/strict');
const exec=require('util').promisify(require('child_process').execFile);
const sid=process.argv[2];
if(!/^[a-f0-9-]{36}$/.test(sid))throw Error('use isolated session');
const probe=require('path').join(require('os').tmpdir(),'hf-delay-'+sid+'.js');
fs.writeFileSync(probe,`const a=eda.sch_SelectControl,c=(await eda.sch_PrimitiveComponent.getAll()).find(c=>c.getState_Designator()===__CLI__.args.ref);
await a.clearSelected();await a.doSelectPrimitives([c.getState_PrimitiveId()]);return Date.now();`);
(async()=>{
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader']});
try{
 const page=await browser.newPage();
 page.on('pageerror',e=>console.error(e.message));
 await page.goto('http://127.0.0.1:18457/console.html');
 await page.waitForFunction(()=>document.querySelector('#viewer')?.contentWindow?.__hackflowsViewer?.getState()?.modelLoaded,null,{timeout:10000});
 await page.evaluate(()=>{
 const win=document.querySelector('#viewer').contentWindow;
 window.state=()=>win.__hackflowsViewer.getState();
 window.times={};
 win.addEventListener('hackflows:selection-change',e=>{ if(e.detail.designator)window.times[e.detail.designator]=Date.now() });
 });
 const pose=()=>page.evaluate(()=>window.state().cameraPose);
 await page.waitForTimeout(900); const start=await pose(),samples=[];
 for(const ref of ['R4','U1','C7','TP4','U3']){
  const {stdout}=await exec('lceda-pro.exe',['invoke','--session',sid,'--code-file',probe,'--args',JSON.stringify({ref})],{windowsHide:true});
  const t=JSON.parse(stdout).value;
  await page.waitForFunction(r=>window.times[r]>=0 && window.state().selectedDesignator===r,ref,{timeout:7000});
  samples.push(await page.evaluate(r=>window.times[r],ref)-t);
  if(start)assert.deepEqual(await pose(),start);
 }
 console.log('selection ms',samples,'median',samples.slice().sort((a,b)=>a-b)[2]);
 if(start){
  await page.click('#hf-focus',{timeout:2000});await page.waitForTimeout(350);
  assert.notDeepEqual(await pose(),start);
  await page.click('#hf-fit');await page.waitForTimeout(350);assert.deepEqual(await pose(),start);
  console.log('camera hold, focus, reset PASS');
 }
}finally{await browser.close()}
})();


