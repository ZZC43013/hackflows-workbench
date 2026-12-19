// Automated browser E2E verification for workbench-3d at 1366x768 and 1920x1080.
// Uses isolated loopback port 3491 and CDP port 9251 (never touches 3456, 3468, 18456, 18457).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createMergedServer } from '../merged-server.mjs';
import { createDemoServer, readBundle } from '../demo/server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
import http from 'node:http';
import { createRequire } from 'node:module';
const connected=process.argv.includes('--connected');
const live=process.argv.includes('--live');
const useExpress = process.argv.includes('--express');
const REVIEW_DIR = path.resolve(__dirname, '..', 'review', connected ? 'connected' : live ? 'live' : useExpress ? 'express' : '.');
function createHostServer() {
  const require = createRequire(import.meta.url);
  const express = require('../../viewer-prototype/node_modules/express');
  const app = express();
  app.use(express.json());
  require('../express-attach-example.cjs').attachWorkbench3dRoutes(app, express);
  app.use('/demo',express.static(path.resolve(__dirname,'../demo')));
  app.get('/board.json', (_,res)=>res.sendFile(path.resolve(__dirname,'../../team-kit/board.json')));
  app.get('/mock-host.mjs', (_,res)=>res.sendFile(path.resolve(__dirname,'../../Hackflows-workbench/mock-host.mjs')));
  app.get('/',(_,res)=>res.send('Host page'));
  return http.createServer(app);
}
const SHOT_DIR = path.join(REVIEW_DIR, 'screenshots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const PORT = 3491;
const CDP_PORT = 9251;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBrowser() {
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No local Chrome/Edge executable found');
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {}
    await sleep(200);
  }
  throw new Error(`Timeout waiting for ${url}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.consoleErrors = [];
    this.pageErrors = [];
    this.failedRequests = [];
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        if (msg.method === 'Runtime.exceptionThrown') {
          this.pageErrors.push(msg.params?.exceptionDetails?.text || 'exception');
        } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
          this.consoleErrors.push(
            (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '),
          );
        } else if (msg.method === 'Network.responseReceived' && msg.params?.response?.status >= 400) {
          this.failedRequests.push(`${msg.params.response.status} ${msg.params.response.url}`);
        }
      }
    });
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Network.enable');
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async setViewport(width, height) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  }

  async goto(url) {
    await this.send('Page.navigate', { url });
    await sleep(600);
  }

  async evalJs(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ''}`);
    }
    return res.result?.value;
  }

  async waitFor(expression, timeoutMs = 25000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const val = await this.evalJs(expression);
        if (val) return val;
      } catch {}
      await sleep(250);
    }
    throw new Error(`Timeout waiting for: ${expression}`);
  }

  async screenshot(filename) {
    await sleep(400);
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    const buf = Buffer.from(data, 'base64');
    fs.writeFileSync(path.join(SHOT_DIR, filename), buf);
    return {
      filename,
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20),
      bytes: buf.length,
    };
  }

  close() {
    try { this.ws?.close(); } catch {}
  }
}

async function run() {
  const fixtureRoot = live && fs.mkdtempSync(path.join(os.tmpdir(),'hf-test-board-'));
  if(live) {
    const root = path.resolve(__dirname,'../../viewer-prototype/exports/hackflows');
    fs.mkdirSync(path.join(fixtureRoot,'active'));
    for(const name of fs.readdirSync(root).filter(n=>n==='manifest.json'||n.endsWith('_nets.json')))
      fs.writeFileSync(path.join(fixtureRoot,'active',name),fs.readFileSync(path.join(root,name)));
  }
  const server = live ? createMergedServer({createDemoServer,readBundle,fixtureRoot}) : useExpress ? createHostServer() : createDemoServer();
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf3d-e2e-'));
  let browserProc = null;
  let cdp = null;

  try {
    const browserBin = findBrowser();
    browserProc = spawn(browserBin, [
      '--headless=new',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu-sandbox',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--window-size=1920,1080',
      'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    let browserStderr = '';
    browserProc.stderr.on('data', (c) => { browserStderr += c.toString(); });

    const listRes = await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/list`, 12000).catch((err) => {
      throw new Error(`${err.message}\nBrowser stderr:\n${browserStderr.slice(0, 800)}`);
    });
    const targets = await listRes.json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();

    const shots = [];
    const checks = {};

    // ==================== 1. 1366x768 Full Integration Flow ====================
    await cdp.setViewport(1366, 768);
    if (connected) {
      await cdp.goto('http://127.0.0.1:3488/live/');
      try {
        await cdp.waitFor("window.__hackflowsConsole && document.getElementById('viewer')?.contentWindow.__hackflowsViewer?.getState().modelLoaded",250000);
        if(process.argv.includes('--pins')){
          await cdp.waitFor("document.querySelector('#liveStatus').textContent.includes('已连接')",45000)
          await sleep(1600)
          await cdp.waitFor("window.hackflowsAgent && !document.getElementById('packet').disabled")
          await cdp.evalJs("window.pinViewer=document.querySelector('#viewer').contentWindow.__hackflowsViewer;true")
          for(const command of ['你看看这个板子，我如何测量VCC和GND?','请直接在 U5 的 5 脚和 2 脚演示测量，红笔接 5 脚，黑笔接 2 脚，不采样。']){
            await cdp.evalJs('window.pinTask=hackflowsAgent.submit('+JSON.stringify(command)+');true')
            await cdp.waitFor("['completed','failed'].includes(hackflowsAgent.getTask(pinTask.id).status)",140000)
            const task=await cdp.evalJs('hackflowsAgent.getTask(pinTask.id)')
            console.log(task.status,task.provider,task.receipts,task.error)
            assert.equal(task.status,'completed')
            if(command.includes('U5')){
              assert.deepEqual(await cdp.evalJs('pinViewer.getProbePair()'),{red:'U5.5',black:'U5.2'})
              assert.equal(await cdp.evalJs('pinViewer.probesLanded()'),true)
              await cdp.screenshot('u5-pins.png')
            }
          }
          return
        }
        if(process.argv.includes('--harness')){
          await cdp.waitFor("window.hackflowsAgent && !document.getElementById('packet').disabled")
          await cdp.evalJs("window.demoTask=hackflowsAgent.submit('用表笔展示一下 VCC 对 GND 的测量过程。只演示移动表笔，不采样。');true")
          await cdp.waitFor("['completed','failed'].includes(hackflowsAgent.getTask(demoTask.id).status)",140000)
          const task=await cdp.evalJs('hackflowsAgent.getTask(demoTask.id)')
          console.log(task.status,task.provider,task.message)
          assert.equal(task.provider,'deepseek-harness')
          assert.equal(task.status,'completed')
          assert.match(task.message,/3D 已落笔/)
          assert.deepEqual(await cdp.evalJs("document.querySelector('#viewer').contentWindow.__hackflowsViewer.getProbePair()"),{red:'TP2',black:'TP11'})
          await cdp.screenshot('harness-probes.png')
          return
        }
        await cdp.waitFor("document.querySelector('#liveStatus').textContent.includes('已连接')",45000);
        if(process.argv.includes('--reselect')){
          await cdp.waitFor("!document.querySelector('[data-target=current]').disabled",12000);
          const ref=await cdp.evalJs("document.querySelector('#viewer').contentWindow.__hackflowsViewer.getState().selectedDesignator");
          assert.ok(ref);
          await cdp.evalJs("document.querySelector('[data-target=current]').click();true");
          await cdp.waitFor("document.querySelector('#receipt').textContent==="+JSON.stringify('已选中 '+ref),12000);
          console.log('EDA confirmed',ref);
        }
        const state=await cdp.evalJs("document.querySelector('#viewer').contentWindow.__hackflowsViewer.getState()");
        console.log(state,cdp.failedRequests,cdp.pageErrors,cdp.consoleErrors);
        assert.equal(state.projectId,'active');
        assert.ok(state.componentCount);
        assert.deepEqual([...cdp.failedRequests,...cdp.pageErrors,...cdp.consoleErrors],[]);
      } finally {
        console.log(await cdp.evalJs('document.body.innerText.slice(0,300)'),cdp.failedRequests,cdp.pageErrors);
        await cdp.screenshot('connected.png');
      }
      return;
    }
    if(live) {
      const manifest=readBundle('active',fixtureRoot).manifest;
      const pulse=async (ref,params={})=>{
        const r=await fetch(BASE_URL+'/api/eda/sync',{method:'POST',headers:{'X-Hackflows':'1','Content-Type':'application/json'},body:JSON.stringify({project:manifest.project.uuid,pcb:manifest.pcbs[0].uuid,protocol:3,navigation:1,client:'fixture',tab:'pcb',source:'pcb',ref,...params})});
        assert.equal(r.status,200);
        return (await r.json()).command;
      };
      await cdp.goto(BASE_URL+'/live/');
      try {
        await cdp.waitFor("window.__hackflowsConsole && document.getElementById('viewer')?.contentWindow.__hackflowsViewer?.getState().modelLoaded",14000);
        await pulse('U1');
        await cdp.waitFor("document.getElementById('consoleInspector').dataset.designator==='U1'",4000);
        assert.equal(await pulse('U1'),null);
        await cdp.evalJs("window.v=document.querySelector('#viewer').contentWindow.__hackflowsViewer;true");
        let observed;
        if(process.argv.includes('--codex')){
          const started=Date.now();
          await cdp.evalJs("document.querySelector('#order').value='请先通过 inspect_workbench 确认当前界面，切到 3D 视图并选中 TP4。';document.querySelector('#order').form.requestSubmit();true");
          const heartbeat=setInterval(async()=>{observed??=await pulse('U1')},1000);
          try{await cdp.waitFor("!document.querySelector('#jobs button:not(.suspect)')",245000)}
          finally{clearInterval(heartbeat)}
          if(observed)assert.equal(observed.ref,'TP4');
          const receipt=await cdp.evalJs("document.querySelector('#jobs').textContent");
          console.log(Date.now()-started,receipt);
          assert.match(receipt,/已选中 TP4.*codex resume/);
        }else if(process.argv.includes('--voice')){
          await cdp.evalJs(`
            // Emulate the backend, never spend account quota in --voice.
            const originalFetch=window.fetch.bind(window)
            window.orders=[]
            window.taskEvents=[]
            window.unsubscribeAgent=hackflowsAgent.subscribe(e=>taskEvents.push(e))
            window.fetch=async(url,opts)=>{
              if(url!=='/api/agent'&&url!=='/voice/step')return originalFetch(url,opts)
              const body=JSON.parse(opts.body)
              if(url==='/voice/step'){
                if(body.ack){window.complete(body.ack);return Response.json({})}
                return Response.json({id:'test-step',plan:{action:'inspect'}})
              }
              orders.push(body)
              if(orders.length===1){
                const ack=await new Promise(resolve=>window.complete=resolve)
                return Response.json({action:'none',reply:ack.result,steps:[{action:'view',ref:'3d'},{action:'select',ref:'TP4'}],suspects:[{ref:'TP4',evidence:'模拟疑点',next:'复测'}]})
              }
              if(orders.length===3)return Response.json({action:'probe',ref:'TP1,TP3'})
              return Response.json({action:'none',reply:'TP4 模拟 '+body.context.ui.panels.history})
            }
            window.originalRTC=window.RTCPeerConnection;
            window.originalCapture=navigator.mediaDevices.getUserMedia;
            window.RTCPeerConnection=class {
              createDataChannel(){return window.testChannel={readyState:'open',send:data=>window.result=JSON.parse(data)}}
              close(){}
            };
            navigator.mediaDevices.getUserMedia=()=>new Promise(()=>{});
            document.querySelector('#talk').click();
            window.emitVoice=data=>testChannel.onmessage({data:JSON.stringify(data)});
            emitVoice({type:'session.started'});
            emitVoice({type:'session.input_transcript.delta',delta:'选中 TP3'});
            true`);
          await sleep(800);
          assert.equal(await cdp.evalJs("document.querySelector('#jobs').children.length"),0);
          await cdp.evalJs(`
            emitVoice({type:'session.input_transcript.delta',delta:'，不对，TP4'});
            for(let i=0;i<2;i++)emitVoice({type:'session.delegation.created',delegation:{target:'client',id:'check'}});
            true`);
          await cdp.waitFor("window.result && document.querySelector('#jobs').textContent.includes('已选中 TP4')");
          assert.equal(await cdp.evalJs("result.delegation_id==='check' && orders.length===1 && orders[0].command==='选中 TP3，不对，TP4' && document.querySelector('#jobs').textContent.includes('模拟疑点')"),true);
          assert.equal(await cdp.evalJs("taskEvents.at(-1).source==='voice' && taskEvents.at(-1).status==='completed'"),true)
          await cdp.evalJs("window.directTask=hackflowsAgent.submit('独立接口调用');window.cancelledTask=hackflowsAgent.submit('排队取消');cancelledTask.cancel();document.querySelector('#talk').click();window.RTCPeerConnection=originalRTC;navigator.mediaDevices.getUserMedia=originalCapture;true");
          await cdp.waitFor("hackflowsAgent.getTask(directTask.id).status==='completed'")
          assert.equal(await cdp.evalJs("hackflowsAgent.getTask(cancelledTask.id).status==='cancelled' && orders.length===2 && taskEvents.at(-1).source==='api'"),true)
        }else await cdp.evalJs("v.selectComponent('TP4',{source:'search',focus:true});true");
        await sleep(450);
        const cmd=observed||await pulse('U1');
        assert.equal(cmd?.ref,'TP4'); assert.equal(cmd.view,'keep');
        await pulse('TP4',{ack:cmd.id,ok:true});
        await cdp.waitFor("document.querySelector('#receipt').textContent.includes('TP4') && document.querySelector('#ref').value==='TP4'");
        if(process.argv.includes('--voice')){
          await cdp.waitFor("!document.querySelector('#packet').disabled");
          const probe="document.querySelector('#viewer').contentWindow.__hackflowsViewer.getProbeTarget()";
          await cdp.waitFor(probe+"==='TP4'");
          const choose=(id,value)=>cdp.evalJs("document.getElementById('"+id+"').value='"+value+"';document.getElementById('"+id+"').onchange();true");
          const pair="document.querySelector('#viewer').contentWindow.__hackflowsViewer.getProbePair()";
          await cdp.evalJs("document.querySelector('#order').value='红笔 TP1 黑笔 TP3';document.querySelector('#order').form.requestSubmit();true");
          await cdp.waitFor(pair+".black==='TP3' && "+probe+"==='TP1' && document.querySelector('#jobs').textContent.includes('3D 已落笔')");
          await choose('redTip','');
          await choose('blackTip','TP2');
          await cdp.waitFor(pair+".black==='TP2' && "+probe+"==='TP4'");
          await choose('redTip','TP3');
          await cdp.waitFor(pair+".black==='TP2' && "+probe+"==='TP3'");
          await choose('redTip','');
          await choose('blackTip','TP11');
          await cdp.evalJs("document.querySelector('#probeGuide').click();true");
          await cdp.waitFor(probe+"===null");
          await cdp.evalJs("document.querySelector('#probeGuide').click();true");
          await cdp.waitFor(probe+"==='TP4'");
          await cdp.evalJs("document.querySelector('#demo').click();true");
          await cdp.waitFor("!document.querySelector('#save').disabled");
          await cdp.evalJs("document.querySelector('#save').click();document.querySelector('#demo').click();document.querySelector('#order').value='TP4 测量记录';document.querySelector('#order').form.requestSubmit();true");
          await cdp.waitFor("document.querySelector('#jobs').textContent.includes('TP4 模拟') && orders.length===4 && orders[3].context.ui.panels.history.includes('3.')");
        }
        await sleep(400);
        assert.equal(await pulse('TP4'),null);
        await cdp.evalJs("document.querySelector('[data-target=schematic]').click()");
        await sleep(400);
        const sch=await pulse('TP4');
        assert.equal(sch?.target,'schematic');
        await pulse('TP4',{ack:sch.id,ok:true,source:'schematic',page:manifest.schematics[0].uuid});
        await sleep(600);
        shots.push(await cdp.screenshot('live.png'));
        assert.equal(await cdp.evalJs('v.getState().materialMode'),'reference');
        assert.equal(await cdp.evalJs("document.documentElement.scrollWidth<=innerWidth"),true);
        if(process.argv.includes('--circuit')){
          await cdp.evalJs("document.querySelector('#order').value='帮我检查 STM32 的复位电路，只在 3D 整板高亮网络和复位脚，淡化背景，并建议测点';document.querySelector('#order').form.requestSubmit();true");
          await cdp.waitFor("!document.querySelector('#jobs button')",130000);
          console.log(await cdp.evalJs("document.querySelector('#jobs').textContent"));
          assert.equal(await cdp.evalJs('v.getState().activeNet'),'RST');
          assert.equal(await cdp.evalJs('v.getState().selectedPad'),'7');
          await cdp.evalJs("v.clearSelection();true");
          await pulse('TP4');
        }
        await cdp.evalJs("document.querySelector('#follow').click(); v.selectComponent('R4',{source:'canvas'});true");
        await sleep(400);
        assert.equal(await pulse('TP4'),null);
        assert.deepEqual(cdp.failedRequests,[]);
        manifest.exportedAt=new Date().toISOString();
        fs.writeFileSync(path.join(fixtureRoot,'active','manifest.json'),JSON.stringify(manifest));
        await cdp.waitFor("document.querySelector('#viewer')?.contentWindow.__hackflowsViewer?.getState().edaContext.version==="+JSON.stringify(manifest.exportedAt)+" && window.__hackflowsConsole && !document.querySelector('#ref').value");
        // The retired version can receive a 409 before the next /api/auto poll.
        const stale='409 '+BASE_URL+'/api/eda/status';
        const rejectedOldStatus=cdp.failedRequests.filter(x=>x===stale).length;
        const report={rejectedOldStatus,checks:['inbound','follow-once','TP4','schematic-ack','disable-follow','version-reset'],errors:[...cdp.pageErrors,...cdp.consoleErrors,...cdp.failedRequests.filter(x=>x!==stale)],shots};
        console.log(JSON.stringify(report));
        fs.writeFileSync(path.join(REVIEW_DIR,'report.json'),JSON.stringify(report,null,2));
        assert.deepEqual(report.errors,[]);
      }catch(e){
        console.log(cdp.pageErrors,cdp.consoleErrors,cdp.failedRequests,await cdp.evalJs('document.body.innerText.slice(0,500)'));
        throw e;
      }
      return;
    }
    await cdp.goto(BASE_URL + (useExpress ? "/demo/?express" : "/demo/"));
    await cdp.waitFor(`Boolean(window.__workbenchDemo?.getMount?.()?.getState?.().sync?.snapshotVerified)`);
    await sleep(500);

    checks.layout1366 = await cdp.evalJs(`(() => ({
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      materialMode: window.__workbenchDemo.getMount().getState().viewer?.materialMode,
      snapshotVerified: window.__workbenchDemo.getMount().getState().sync.snapshotVerified,
      edaOnline: window.__workbenchDemo.getMount().getState().eda.online,
    }))()`);
    assert.equal(checks.layout1366.overflowX, false, '1366x768 must have zero horizontal overflow');
    assert.equal(checks.layout1366.snapshotVerified, true);
    assert.equal(checks.layout1366.materialMode, 'reference', 'Calibrated blue soldermask reference material must be preserved');
    assert.equal(checks.layout1366.edaOnline, true);

    // Step A: Simulated EDA selects U1 -> 3D focuses U1, does NOT mutate host TP or auto-locate EDA
    await cdp.evalJs(`document.getElementById('btnSimEdaU1').click()`);
    await sleep(450);
    checks.edaSelectU1 = await cdp.evalJs(`(async () => {
      const m = window.__workbenchDemo.getMount().getState();
      const ctx = await window.__workbenchDemo.getHost().getContext();
      return {
        viewerDes: m.sync.selectedDesignator,
        isTp: m.sync.selectedIsTestPoint,
        hostRef: ctx.ref,
        hostStep: ctx.step_id,
        edaOutcome: m.eda.outcome,
      };
    })()`);
    assert.equal(checks.edaSelectU1.viewerDes, 'U1');
    assert.equal(checks.edaSelectU1.isTp, false);
    assert.equal(checks.edaSelectU1.hostRef, null, 'EDA selecting U1 must NOT write non-TP to host');
    assert.equal(checks.edaSelectU1.edaOutcome, null, 'EDA inbound select must NOT auto-call locate');
    shots.push(await cdp.screenshot('demo_1366x768_01_u1.png'));

    // Step B: U1 -> pin 7 -> RST full net + bottom X-ray
    await cdp.evalJs(`(() => {
      const details = document.querySelector('#model-slot details[data-section="pins"]');
      if (details) details.open = true;
      const row = document.querySelector('#model-slot tr.pin-row[data-pad="7"]');
      if (!row) throw new Error('U1 pin 7 row missing');
      row.click();
    })()`);
    await sleep(300);
    await cdp.evalJs(`(() => {
      document.querySelector('#model-slot [data-action="focus-net"]').click();
      document.querySelector('#model-slot [data-action="toggle-xray"]').click();
    })()`);
    await sleep(450);

    checks.rstNet = await cdp.evalJs(`(() => {
      const st = window.__workbenchDemo.getMount().getState();
      const endpoints = Array.from(document.querySelectorAll('#model-slot .endpoint-btn')).map((b) => b.textContent.trim()).sort();
      return { activeNet: st.sync.activeNet, endpoints };
    })()`);
    assert.equal(checks.rstNet.activeNet, 'RST');
    assert.deepEqual(checks.rstNet.endpoints, ['C7.1', 'F2.1', 'J2.4', 'R4.2', 'TP4.1', 'U1.7']);
    shots.push(await cdp.screenshot('demo_1366x768_02_rst_full.png'));

    // Step C: Jump to TP4 -> host updates ONCE to TP4 (s1) -> confirm mock reading -> user clicks Locate in EDA
    await cdp.evalJs(`(() => {
      window.__workbenchDemo.getMount().setXray(false);
      document.querySelector('#model-slot .endpoint-btn[data-jump-designator="TP4"]').click();
    })()`);
    await sleep(450);
    await cdp.evalJs(`document.getElementById('btnHostConfirm').click()`);
    await sleep(200);
    await cdp.evalJs(`document.getElementById('btnSimLocate').click()`);
    await sleep(650);

    checks.tp4SyncAndEda = await cdp.evalJs(`(async () => {
      const st = window.__workbenchDemo.getMount().getState();
      const ctx = await window.__workbenchDemo.getHost().getContext();
      return {
        viewerDes: st.sync.selectedDesignator,
        hostRef: ctx.ref,
        hostStep: ctx.step_id,
        tpCard: document.querySelector('#model-slot .tp-card')?.textContent || '',
        hostReading: ctx.latest?.value ?? null,
        edaOutcome: st.eda.outcome,
      };
    })()`);
    assert.equal(checks.tp4SyncAndEda.viewerDes, 'TP4');
    assert.equal(checks.tp4SyncAndEda.hostRef, 'TP4');
    assert.equal(checks.tp4SyncAndEda.hostStep, 's1', 'Reverse TP4 click must update host exactly once');
    assert.match(checks.tp4SyncAndEda.tpCard, /正常档，USB供电，相对GND.*约3\.3V/);
    assert.equal(checks.tp4SyncAndEda.hostReading, 0.02);
    assert.equal(checks.tp4SyncAndEda.edaOutcome?.state, 'selected');
    assert.equal(checks.tp4SyncAndEda.edaOutcome?.zoomed, true);
    shots.push(await cdp.screenshot('demo_1366x768_03_tp4_sync_eda.png'));

    // Step D: Host selects TP2 -> 3D syncs to TP2 without loop -> EDA offline retains 3D independent operation
    await cdp.evalJs(`(() => {
      const sel = document.getElementById('hostTpSelect');
      sel.value = 'TP2';
      sel.dispatchEvent(new Event('change'));
    })()`);
    await sleep(400);
    await cdp.evalJs(`document.getElementById('btnSimEdaOffline').click()`);
    await sleep(250);
    await cdp.evalJs(`window.__workbenchDemo.getMount().focus('R4', { source: 'canvas' })`);
    await sleep(300);

    checks.offlineAndNonTp = await cdp.evalJs(`(async () => {
      const st = window.__workbenchDemo.getMount().getState();
      const ctx = await window.__workbenchDemo.getHost().getContext();
      return {
        edaOnline: st.eda.online,
        locateDisabled: document.getElementById('btnSimLocate').disabled,
        viewerDes: st.sync.selectedDesignator,
        hostRef: ctx.ref,
        hostStep: ctx.step_id,
      };
    })()`);
    assert.equal(checks.offlineAndNonTp.edaOnline, false);
    assert.equal(checks.offlineAndNonTp.locateDisabled, true);
    assert.equal(checks.offlineAndNonTp.viewerDes, 'R4', '3D must remain independently usable when EDA is offline');
    assert.equal(checks.offlineAndNonTp.hostRef, 'TP2');
    assert.equal(checks.offlineAndNonTp.hostStep, 's2', 'Host step must not be echoed or overwritten by R4');

    // Step E: Duplicate mount replaces prior instance cleanly, then Unmount restores empty #model-slot
    const remountReplaced = await cdp.evalJs(`(async () => {
      const m2 = await window.__workbenchDemo.mount();
      return m2.getState().replacedPrevious;
    })()`);
    assert.equal(remountReplaced, true, 'Duplicate mount on same container must cleanly replace prior instance');

    await cdp.evalJs(`document.getElementById('btnUnmount').click()`);
    await sleep(300);
    checks.unmounted = await cdp.evalJs(`(() => ({
      slotChildren: document.getElementById('model-slot').childNodes.length,
      mountObj: window.__workbenchDemo.getMount(),
    }))()`);
    assert.equal(checks.unmounted.slotChildren, 0, '#model-slot must be completely empty after destroy()');
    assert.equal(checks.unmounted.mountObj, null);
    shots.push(await cdp.screenshot('demo_1366x768_04_unmounted_empty_slot.png'));

    // ==================== 2. 1920x1080 Full Viewport Screenshots ====================
    await cdp.setViewport(1920, 1080);
    await cdp.evalJs(`window.__workbenchDemo.mount()`);
    await cdp.waitFor(`Boolean(window.__workbenchDemo?.getMount?.()?.getState?.().sync?.snapshotVerified)`);
    await sleep(450);

    checks.layout1920 = await cdp.evalJs(`(() => ({
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }))()`);
    assert.equal(checks.layout1920.overflowX, false, '1920x1080 must have zero horizontal overflow');

    await cdp.evalJs(`(() => {
      const m = window.__workbenchDemo.getMount();
      m.focus('U1', { focus: true, source: 'eda' });
      m.selectNet('RST', '7');
      m.focusNet('RST');
      m.setXray(true);
    })()`);
    await sleep(500);
    shots.push(await cdp.screenshot('demo_1920x1080_01_u1_rst.png'));

    await cdp.evalJs(`(() => {
      const m = window.__workbenchDemo.getMount();
      m.setXray(false);
      document.querySelector('#model-slot .endpoint-btn[data-jump-designator="TP4"]').click();
    })()`);
    await sleep(450);
    await cdp.evalJs(`document.getElementById('btnSimLocate').click()`);
    await sleep(600);
    shots.push(await cdp.screenshot('demo_1920x1080_02_tp4_sync.png'));

    const report = {
      ok: cdp.consoleErrors.length === 0 && cdp.pageErrors.length === 0 && cdp.failedRequests.length === 0,
      verifiedAt: new Date().toISOString(),
      port: PORT,
      consoleErrors: cdp.consoleErrors,
      pageErrors: cdp.pageErrors,
      failedRequests: cdp.failedRequests,
      checks,
      shots,
    };
    fs.writeFileSync(path.join(REVIEW_DIR, 'e2e-report.json'), JSON.stringify(report, null, 2), 'utf8');
    console.log(JSON.stringify(report, null, 2));
    assert.equal(report.ok, true, 'Browser E2E must have zero console/page/network errors');
  } finally {
    cdp?.close();
    try { browserProc?.kill(); } catch {}
    await new Promise((resolve) => server.close(resolve));
    if(fixtureRoot)fs.rmSync(fixtureRoot,{recursive:true,force:true});
    await sleep(250);
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
}

run().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exitCode = 1;
});

