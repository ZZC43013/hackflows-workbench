const {chromium}=require('playwright-core'),assert=require('node:assert/strict');
const m=require('../../viewer-prototype/exports/hackflows/manifest.json');
const t=require('node:test');
t('isolated browser selection and outgoing commands',{timeout:45000},async t=>{
 const proc=require('node:child_process').spawn(process.execPath,[__dirname+'/../preview.js'],{env:{...process.env,HF_TEST_PREVIEW:'1'},windowsHide:true,stdio:['ignore','pipe','inherit']});
 t.after(()=>proc.kill());
 const url=await new Promise((res,rej)=>{proc.stdout.once('data',x=>res(new URL(String(x).trim())));proc.once('exit',()=>rej(Error('preview stopped')))});
 const sync=async body=>{
  const r=await fetch(url.origin+'/api/eda/sync',{method:'POST',headers:{'X-Hackflows':'1','Content-Type':'application/json'},body:JSON.stringify({project:m.project.uuid,pcb:m.pcbs[0].uuid,page:m.pcbs[0].uuid,source:'pcb',tab:'x',client:'test',controls:1,pads:1,navigation:1,protocol:3,ref:null,...body})});
  assert.equal(r.status,200);return (await r.json()).command;
 };
 const browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader']});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1500,height:920}});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',msg=>{if(/Shader Error|VALIDATE_STATUS/.test(msg.text()))errors.push(msg.text())});
 await page.route('**/app.js*',async route=>{
   const response=await route.fetch();
   await route.fulfill({response,body:await response.text()+`
     window.pointFor=(ref,pad)=>{
       const c=state.catalog.get(ref),pt=pad?c.pins.find(x=>x.padNumber===pad):c;
       const pos=state.modelGroup.localToWorld(new THREE.Vector3(pt.x,pt.y,0)).project(state.three.camera);
       const b=state.three.renderer.domElement.getBoundingClientRect();
       return [b.left+(1+pos.x)*b.width/2,b.top+(1-pos.y)*b.height/2]
     };`});
 });
 await page.goto(url.href);
 const wait=fn=>page.waitForFunction(fn,null,{timeout:12000});
 try{
 await wait(()=>document.querySelector('#viewer').contentWindow.__hackflowsViewer?.getState().modelLoaded);
 await sync({refs:['U1','U2']});
 await wait(()=>document.querySelector('#viewer').contentWindow.__hackflowsViewer.getSelection().length===2);
 await sync({ref:'U1',pad:'7',net:'RST'});
 await wait(()=>document.querySelector('#viewer').contentWindow.__hackflowsViewer.getState().selectedPad==='7');
 await sync({net:'TX'});
 await wait(()=>document.querySelector('#viewer').contentWindow.__hackflowsViewer.getState().activeNet==='TX');
 assert.equal(await page.evaluate(()=>document.querySelector('#viewer').contentWindow.__hackflowsViewer.getState().selectedDesignator),null);
 await page.evaluate(()=>document.querySelector('#viewer').contentWindow.__hackflowsViewer.setCameraPreset('top'));
 await page.waitForTimeout(400);
 const click=async(ref,modifier,pad)=>{
   const xy=await page.evaluate(([ref,pad])=>{
     const f=document.querySelector('#viewer'),b=f.getBoundingClientRect(),[x,y]=f.contentWindow.pointFor(ref,pad);
     return [x+b.left,y+b.top];
   },[ref,pad]);
   if(modifier)await page.keyboard.down(modifier);
   await page.mouse.click(...xy);
   if(modifier)await page.keyboard.up(modifier);
 };
 await sync({ref:'U1'});await page.waitForTimeout(350);
 await click('U2','Control');
 const command=async data=>{for(let i=0;i<25;i++){await page.waitForTimeout(100);const c=await sync(data);if(c)return c}throw Error('no command')};
 const c=await command({ref:'U1'});assert.deepEqual(c.refs,['U1','U2']);
 await sync({ack:c.id,ok:true,refs:c.refs});
 await page.waitForTimeout(350);
 await click('U1','Alt','7');
 const pad=await command({refs:c.refs});assert.equal(pad.pad,'7');assert.equal(pad.action,'pad');
 await sync({ack:pad.id,ok:true,ref:'U1',net:'RST',pad:'7'});
 await page.waitForTimeout(350);
 await page.selectOption('select[aria-label="网络高亮"]','TX');
 const net=await command({ref:'U1',net:'RST',pad:'7'});assert.equal(net.action,'highlight');assert.equal(net.net,'TX');
 await sync({ack:net.id,ok:true,netApplied:'TX',netAction:'highlight',ref:'U1',net:'RST',pad:'7'});
 await page.waitForTimeout(300);
 await page.uncheck('#hf-follow');
 await page.selectOption('select[aria-label="网络高亮"]','RST');
 await page.getByRole('button',{name:'选关联器件 (6)'}).click({timeout:3000});
 const group=()=>page.evaluate(()=>document.querySelector('#viewer').contentWindow.__hackflowsViewer.getSelection().sort());
 assert.deepEqual(await group(),['C7','F2','J2','R4','TP4','U1']);
 await page.getByRole('button',{name:'反选'}).click();
 assert.equal((await group()).length,63);
 const [cx,cy]=await page.evaluate(()=>{
   const f=document.querySelector('#viewer'),b=f.getBoundingClientRect(),[x,y]=f.contentWindow.pointFor('U1');
   return [x+b.left,y+b.top];
 });
 await page.keyboard.down('Shift');await page.mouse.move(cx-7,cy-7);await page.mouse.down();
 await page.mouse.move(cx+7,cy+7,{steps:4});await page.mouse.up();await page.keyboard.up('Shift');
 assert.deepEqual(await group(),['U1']);
 assert.deepEqual(errors,[]);
 }catch(e){console.log(errors,await page.evaluate(()=>[document.querySelector('.hf-navigation')?.innerText,document.querySelector('#viewer').contentWindow.__hackflowsViewer?.getState()]));throw e}
});
