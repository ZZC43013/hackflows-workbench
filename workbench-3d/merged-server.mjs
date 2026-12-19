import dgram from 'node:dgram';
import {attachVoice} from '../workbench/server.mjs';
import net from 'node:net';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const express = require('../viewer-prototype/node_modules/express');
const repo = fileURLToPath(new URL('../',import.meta.url));
const extension = path.join(repo,'hackflows-eda-extension');

export function createMergedServer({createDemoServer,readBundle,fixtureRoot}) {
  const app = express();
  const demo = createDemoServer();
  const root = fixtureRoot || path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'Hackflows', 'exports-cache', 'exports');
  fs.mkdirSync(root,{recursive:true});
  const server = http.createServer(app);
  // Renamed/imported copies receive fresh UUIDs. Only reuse the reference board
  // if every placement, BOM row, pin, track and via still matches.
  function prepareBoard(manifest,stage) {
    const pcb=manifest.pcbs[0];
    if(manifest.project.name!=='hackflows'||!pcb.netsJson||!pcb.bomCsv||!pcb.pnpCsv)return;
    const sample=readBundle('hackflows');
    const board=sample?.pcbs[0];
    if(!board)return;
    const sampleDir=path.join(repo,'viewer-prototype/exports/hackflows');
    const data=(dir,item)=>fs.readFileSync(path.join(dir,path.basename(item.name)));
    const nets=JSON.parse(data(stage,pcb.netsJson));
    if(!['components','tracks','vias'].every(k=>Array.isArray(nets[k]) && JSON.stringify(nets[k])===JSON.stringify(board.netsData[k])) ||
       !['bomCsv','pnpCsv'].every(k=>data(stage,pcb[k]).equals(data(sampleDir,board[k]))))return;
    manifest.referenceVerified=true;
    if(pcb.model3dObj?.name)return;
    const raw=data(sampleDir,board.model3dObj);
    if(raw.subarray(0,2).toString()!=='PK')return;
    fs.writeFileSync(path.join(stage,'cached-model.zip'),raw);
    pcb.model3dObj={name:'cached-model.zip',size:raw.length,type:'application/zip'};
    manifest.cachedGeometry={version:sample.manifest.exportedAt,project:sample.manifest.project.uuid};
    manifest.errors.push('嘉立创未返回 OBJ，使用已核对布局的缓存模型');
  }
  // Keep fixture heartbeats local and never join the real EDA hub.
  const bridge=express.Router();
  bridge.locals=app.locals;
  let listener, auto, problem;
  app.use((req,res,next)=>{
    if(!['localhost','127.0.0.1'].includes(req.hostname))return res.sendStatus(403);
    res.set('Cache-Control','no-store');
    next();
  });
  const visionPort=Number(process.env.VISION_PORT||8770);
  app.use(['/api/vision','/voice','/api/agent'],express.json({limit:'8mb'}));
  app.all('/api/vision/*',(req,res)=>{
    if(['POST','PUT','PATCH','DELETE'].includes(req.method)){
      const origin=req.get('origin');
      if(origin && origin!=='http://'+req.get('host'))return res.status(403).json({ok:false,error:'forbidden origin',code:'forbidden_origin'});
    }
    const headers={};
    for(const k of ['accept','last-event-id','content-type'])if(req.get(k))headers[k]=req.get(k);
    const hasBody=!['GET','HEAD'].includes(req.method)&&req.body!==undefined;
    const payload=hasBody?Buffer.from(JSON.stringify(req.body),'utf8'):null;
    if(payload){headers['content-type']='application/json';headers['content-length']=String(payload.length);}
    const upstream=http.request({host:'127.0.0.1',port:visionPort,path:req.originalUrl,method:req.method,headers},up=>{
      const ctype=up.headers['content-type']||'';
      if(ctype.includes('text/event-stream')){
        res.writeHead(up.statusCode||200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive'});
        res.flushHeaders?.();
        up.pipe(res);
        req.once('close',()=>up.destroy());
        return;
      }
      const out={};
      if(up.headers['content-type'])out['Content-Type']=up.headers['content-type'];
      if(up.headers['cache-control'])out['Cache-Control']=up.headers['cache-control'];
      res.writeHead(up.statusCode||200,out);
      up.pipe(res);
    });
    upstream.on('error',()=>{
      if(!res.headersSent)res.status(502).json({ok:false,error:'Cloud Vision backend unavailable (port '+visionPort+')',code:'vision_unavailable'});
    });
    if(payload)upstream.write(payload);
    upstream.end();
  });
  const visionStatic=path.join(repo,'hardware_agent','vision','static');
  const visionAllowed=new Set(['vision-camera.js','vision-live.js','vision-overlay.js','vision-geometry.mjs','vision-panel.js','vision-panel.css']);
  app.get('/vision-assets/:name',(req,res)=>{
    if(!visionAllowed.has(req.params.name))return res.sendStatus(404);
    const file=path.join(visionStatic,req.params.name);
    if(!fs.existsSync(file))return res.sendStatus(404);
    res.sendFile(file);
  });
  app.use(express.json());
  if(!fixtureRoot){
    let sawClient=false,lastBeat=0,shutdownTimer=null;
    const stopCompanionPorts=()=>{
      try{
        const {execFileSync}=require('node:child_process');
        if(process.platform==='win32'){
          execFileSync('powershell.exe',['-NoProfile','-Command',
            'Get-NetTCPConnection -LocalPort 8766,8770 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }'
          ],{windowsHide:true,stdio:'ignore',timeout:5000});
        }
      }catch{}
    };
    const shutdownAll=()=>{
      if(shutdownTimer){clearTimeout(shutdownTimer);shutdownTimer=null;}
      console.log('Frontend closed; shutting down workbench and companion services...');
      stopCompanionPorts();
      try{listener?.close();}catch{}
      try{server.close(()=>process.exit(0));}catch{process.exit(0);}
      setTimeout(()=>process.exit(0),1500).unref?.();
    };
    const scheduleShutdown=(ms=6000)=>{
      if(shutdownTimer)clearTimeout(shutdownTimer);
      shutdownTimer=setTimeout(()=>{
        if(Date.now()-lastBeat>=ms-500)shutdownAll();
      },ms);
      shutdownTimer.unref?.();
    };
    app.post('/api/lifecycle/heartbeat',(req,res)=>{
      sawClient=true;lastBeat=Date.now();
      if(shutdownTimer){clearTimeout(shutdownTimer);shutdownTimer=null;}
      res.json({ok:true});
    });
    app.post('/api/lifecycle/bye',(req,res)=>{
      if(sawClient)scheduleShutdown(6000);
      res.status(204).end();
    });
    const watch=setInterval(()=>{
      if(sawClient&&Date.now()-lastBeat>15000)shutdownAll();
    },3000);
    watch.unref?.();
    server.once('close',()=>clearInterval(watch));
  }
  require(path.join(extension,'debug-host.cjs')).install(app,root);
  const memory=attachVoice(app,()=>readBundle('active',root),!!fixtureRoot);
  server.on('close',()=>memory.close());
  app.use(bridge);
  if(fixtureRoot)require(path.join(extension,'eda-bridge.js'))(app,root,Date.now,'active');
  server.once('close',()=>listener?.close());
  app.post('/api/auto',(req,res,next)=>{
    if(req.get('X-Hackflows')!=='1'||(req.get('origin') && req.get('origin')!=='http://'+req.get('host')))return res.sendStatus(403);
    if(fixtureRoot){
      const data=readBundle('active',root);
      return res.json({message:'测试快照',version:data?.manifest.exportedAt});
    }
    if(problem)return res.status(503).json({message:problem});
    if(!listener){
      try {
        listener=require(path.join(extension,'attach.cjs'))(bridge,express,root,18456,'active');
        const child=express();
        child.locals=app.locals;
        require(path.join(extension,'auto.cjs'))(child,root,{workbench:true,prepareBoard});
        auto=child;
      } catch(e) {
        listener?.close();
        problem=e.message;
        return res.status(503).json({message:problem});
      }
    }
    return auto(req,res,next);
  });
  app.get('/api/exports/active/bundle',(req,res)=>{
    const data=readBundle('active',root);
    if(fixtureRoot && data)Object.assign(data,{pcbs:readBundle('hackflows').pcbs,baseUrl:'/exports/hackflows'});
    if(!data)return res.sendStatus(404);
    if(!fixtureRoot && !data.manifest.referenceVerified) data.testPoints=[];
    res.json(data);
  });
  app.use('/exports/active',express.static(path.join(root,'active'),{fallthrough:false}));
  for(const file of ['workbench.mjs','follow-selection.mjs','agent-tool.mjs'])
    app.get('/eda/'+file,(_,res)=>res.sendFile(path.join(extension,file)));
app.get('/api/cam/route', (req, res) => {
  const host = String(req.query.host || '');
  const octets = host.split('.').map(Number);
  const privateAddress = net.isIP(host) === 4 && octets.length === 4 && (
    octets[0] === 10 ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
    (octets[0] === 192 && octets[1] === 168) ||
    (octets[0] === 169 && octets[1] === 254)
  );
  if (!privateAddress) return res.status(400).json({ error: 'CAM host must be a private IPv4 address' });

  const socket = dgram.createSocket('udp4');
  const fail = () => {
    try { socket.close(); } catch {}
    if (!res.headersSent) res.status(502).json({ error: 'Cannot select a route to the CAM device' });
  };
  const timer = setTimeout(fail, 3000);
  socket.once('error', () => {
    clearTimeout(timer);
    fail();
  });
  socket.connect(8001, host, () => {
    clearTimeout(timer);
    const address = socket.address().address;
    socket.close();
    res.set('Cache-Control', 'no-store');
    res.json({ address });
  });
});

  const elysiaWallDir = process.env.ELYSIA_WALLPAPER_DIR || path.join(repo, 'viewer-prototype', 'public', 'elysia', 'wallpapers');
  const elysiaImgRe = /\.(jpg|jpeg|png|webp|gif)$/i;
  app.get('/api/elysia/wallpapers', (_req, res) => {
    const items = [
      { id: 'builtin:bg-default', name: '052 - 月夜樱花白鸽捧花壁纸（默认）', url: '/elysia/bg-default.jpg', source: 'builtin' },
      { id: 'builtin:idle', name: '034 - 星海中的白裙少女', url: '/elysia/idle.jpg', source: 'builtin' },
    ];
    try {
      if (fs.existsSync(elysiaWallDir) && fs.statSync(elysiaWallDir).isDirectory()) {
        for (const f of fs.readdirSync(elysiaWallDir).sort((a, b) => a.localeCompare(b, 'zh-CN'))) {
          if (!elysiaImgRe.test(f)) continue;
          const full = path.join(elysiaWallDir, f);
          try { if (!fs.statSync(full).isFile()) continue; } catch { continue; }
          items.push({
            id: 'local:' + f,
            name: f.replace(/\.[^.]+$/, ''),
            url: '/api/elysia/wallpaper?name=' + encodeURIComponent(f),
            source: 'local',
          });
        }
      }
    } catch {}
    res.set('Cache-Control', 'no-store');
    res.json({ dir: elysiaWallDir, items });
  });
  app.get('/api/elysia/wallpaper', (req, res) => {
    const raw = String(req.query.name || '');
    const safe = path.basename(raw);
    if (!safe || safe !== raw || !elysiaImgRe.test(safe)) return res.sendStatus(400);
    const full = path.resolve(elysiaWallDir, safe);
    if (path.dirname(full) !== path.resolve(elysiaWallDir)) return res.sendStatus(403);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return res.sendStatus(404);
    res.set('Cache-Control', 'public, max-age=3600');
    res.sendFile(full);
  });

  for(const file of ['probe-controller.js','probe-mesh.js','tutorial-steps.js'])
    app.get('/probes/'+file,(_,res)=>res.sendFile(path.join(repo,'probe-tutorial/public',file)));
  app.get('/live/',(_,res)=>{
    const html=fs.readFileSync(path.join(repo,'viewer-prototype/public/console.html'),'utf8')
      .replace(/<iframe id="viewer"[^>]*><\/iframe>/,'<div id="model-slot"></div>')
      .replace('</head>','<link rel="stylesheet" href="/vision-assets/vision-panel.css"><style>#cameraDock.vision-dock{background:#0b1622f2;border:1px solid #2b4356;border-radius:10px;box-shadow:0 14px 36px rgba(0,0,0,.55);color:#dcebf4;overflow:hidden}#cameraHandle{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px 9px;background:#102030;border-bottom:1px solid #243a4d;cursor:move;font-size:11px;font-weight:600;color:#dbeaf5}#cameraHandle button{border:1px solid #344e63;background:#172b3d;color:#cfe4f2;border-radius:4px;padding:2px 6px;font-size:10px;cursor:pointer}#cameraHandle button:hover{border-color:#53e3c4;color:#fff}#cameraDock.minimized #cameraBody{display:none}.cv-video{position:relative;background:#03080d}.cv-placeholder{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:#7fa0b5;font-size:10px}.cam-card{display:none!important}#cvWebrtcFrame{position:absolute;inset:0;width:100%;height:100%;border:0;z-index:2;background:#080c12}#cvWebrtcFrame[hidden]{display:none}.cv-rtc-row{display:flex;gap:4px;padding:4px 6px 0;background:#0b1622}.cv-rtc-row input{flex:1;min-width:0;background:#071019;border:1px solid #2e455b;color:#e2edf8;border-radius:4px;padding:3px 6px;font:11px ui-monospace,Consolas,monospace}</style></head>')
      .replace('src="/console.js"','src="/workbench-3d/live.js"')
      .replace('</body>',`<div id="cameraDock" class="vision-dock" style="position:fixed;right:18px;bottom:56px;z-index:40">
  <div id="cameraHandle">
    <span class="cv-title">02 · 松果 CAM 视频流 <em class="cv-badge" title="Cloud Vision 实时视觉分析">AI</em></span>
    <div class="cv-head-actions">
      <button id="cvToggleAnalysis" type="button" aria-label="展开或收起视觉分析" title="展开/收起 AI 分析面板">AI 分析</button>
      <button id="cameraMin" type="button" aria-label="收起视频">收起</button>
    </div>
  </div>
  <div id="cameraBody">
    <div class="cv-main">
      <div class="video cv-video" id="cvVideoWrap">
        <video id="cvVideo" autoplay muted playsinline></video>
        <iframe id="cvWebrtcFrame" title="松果 CAM WebRTC 视频流" allow="autoplay; camera; microphone" referrerpolicy="no-referrer" hidden></iframe>
        <canvas id="cvOverlay" aria-label="视觉分析标注层"></canvas>
        <div id="cvPlaceholder" class="cv-placeholder">
          <span class="cam-placeholder">CAM 01 · 等待视频源</span>
          <div class="camgraphic"></div>
          <span class="camtime">输入设备 IP 点“直连”或使用“本机 / 复用页”</span>
        </div>
        <div class="cv-hud">
          <span id="cvCameraChip" class="cv-chip">摄像头未连接</span>
          <span id="cvMonitorChip" class="cv-chip">监控关闭</span>
          <span id="cvRealtimeChip" class="cv-chip">实时视频关闭</span>
        </div>
        <div id="cvToast" class="cv-toast hidden" role="alert"></div>
      </div>
      <div class="cv-rtc-row">
        <input id="cvRtcUrl" type="text" placeholder="CAM IP 或 URL，如 10.174.103.1" aria-label="松果 CAM IP 或 URL" />
        <button id="cvRtcConnect" class="cv-btn" type="button" title="直连松果 CAM WebRTC 视频流">直连</button>
        <button id="cvRtcStop" class="cv-btn" type="button" hidden title="断开 WebRTC 直连">断开</button>
      </div>
      <div class="cv-toolbar">
        <button id="cvStartLocal" class="cv-btn" type="button" title="启动本机摄像头">本机</button>
        <button id="cvStartDisplay" class="cv-btn" type="button" title="捕获已打开的松果 CAM 页面">复用页</button>
        <button id="cvStop" class="cv-btn" type="button" title="停止摄像头并释放会话">停止</button>
        <button id="cvMonitorToggle" class="cv-btn" type="button" title="开启/暂停持续视觉监控">监控</button>
        <button id="cvRealtimeToggle" class="cv-btn" type="button" title="开始/停止 MiniCPM-V 实时视频片段分析">实时视频</button>
      </div>
      <div class="cv-meta" id="cvFrameInfo">尚无画面 · 拖动窗口可移动</div>
    </div>
    <div class="cv-analysis" id="cvAnalysis">
      <div class="cv-tabs" role="tablist">
        <button class="cv-tab active" data-vtab="alerts" type="button">告警 <span id="cvActiveCount" class="cv-count">0</span></button>
        <button class="cv-tab" data-vtab="ask" type="button">提问</button>
        <button class="cv-tab" data-vtab="history" type="button">记录 <span id="cvHistoryCount" class="cv-count">0</span></button>
        <button class="cv-tab" data-vtab="realtime" type="button">实时视频</button>
      </div>
      <div class="cv-pane active" id="cvPaneAlerts">
        <div class="cv-history-head"><span>当前异常</span><button id="cvClearPinAlerts" class="cv-link" type="button">回到实时标注</button></div>
        <div id="cvActiveList" class="cv-list"><div class="cv-empty">暂无异常</div></div>
        <div id="cvDetail" class="cv-detail"><div class="cv-empty">点击异常查看详情</div></div>
      </div>
      <div class="cv-pane" id="cvPaneAsk">
        <textarea id="cvQuestion" rows="2" maxlength="1000" placeholder="例如：当前画面是否有明显异常？请标出位置并说明依据。"></textarea>
        <div class="cv-ask-row">
          <span class="cv-check">MiniCPM-V 截图问答</span>
          <button id="cvAsk" class="cv-btn primary" type="button">提问分析</button>
        </div>
        <div id="cvAnswer" class="cv-answer"><div class="cv-empty">提问会立即截取当前画面并调用视觉模型。</div></div>
      </div>
      <div class="cv-pane" id="cvPaneHistory">
        <div class="cv-history-head"><span>分析历史</span><button id="cvClearPin" class="cv-link" type="button">回到实时标注</button></div>
        <div id="cvHistory" class="cv-history"><div class="cv-empty">暂无分析记录</div></div>
      </div>
      <div class="cv-pane" id="cvPaneRealtime">
        <div id="cvRtState" class="cv-kv"><div class="cv-empty">实时视频分析未开启</div></div>
        <div id="cvRtConversation" class="cv-conversation"><div class="cv-empty">开启后显示连续视频片段的分析结果</div></div>
        <div id="cvRtEvents" class="cv-events"><div class="cv-empty">尚无事件</div></div>
      </div>
    </div>
  </div>
</div>
<button class="btn camera-button" id="cameraShow" style="position:fixed;right:18px;bottom:18px;z-index:39;display:none">显示视频窗口</button>
<script>(()=>{window.__hackflowsCamera={snapshot({maxWidth=960,quality=0.82}={}){const v=document.getElementById('cvVideo');if(!v||v.readyState<2||!v.videoWidth||!v.videoHeight)return null;const scale=Math.min(1,maxWidth/v.videoWidth);const w=Math.max(1,Math.round(v.videoWidth*scale)),h=Math.max(1,Math.round(v.videoHeight*scale));const c=document.createElement('canvas');c.width=w;c.height=h;const ctx=c.getContext('2d');if(!ctx)return null;ctx.drawImage(v,0,0,w,h);try{return {dataUrl:c.toDataURL('image/jpeg',quality),width:w,height:h,capturedAt:Date.now()};}catch{return null;}}};const dock=document.getElementById('cameraDock'),handle=document.getElementById('cameraHandle'),minBtn=document.getElementById('cameraMin'),showBtn=document.getElementById('cameraShow');if(!dock||!handle)return;let drag=null;const clamp=()=>{const r=dock.getBoundingClientRect();dock.style.left=Math.max(0,Math.min(innerWidth-dock.offsetWidth,r.left))+'px';dock.style.top=Math.max(0,Math.min(innerHeight-dock.offsetHeight,r.top))+'px';dock.style.right='auto';dock.style.bottom='auto';};handle.addEventListener('pointerdown',e=>{if(e.target.closest('button'))return;e.preventDefault();const r=dock.getBoundingClientRect();drag={dx:e.clientX-r.left,dy:e.clientY-r.top};dock.style.left=r.left+'px';dock.style.top=r.top+'px';dock.style.right='auto';dock.style.bottom='auto';handle.setPointerCapture(e.pointerId);});handle.addEventListener('pointermove',e=>{if(!drag)return;dock.style.left=Math.max(0,Math.min(innerWidth-dock.offsetWidth,e.clientX-drag.dx))+'px';dock.style.top=Math.max(0,Math.min(innerHeight-dock.offsetHeight,e.clientY-drag.dy))+'px';});const stopDrag=()=>{drag=null;};handle.addEventListener('pointerup',stopDrag);handle.addEventListener('pointercancel',stopDrag);window.addEventListener('resize',()=>{if(dock.style.left)clamp();});if(minBtn)minBtn.onclick=()=>{const m=dock.classList.toggle('minimized');minBtn.textContent=m?'展开':'收起';};if(showBtn)showBtn.onclick=()=>{dock.style.display='';dock.classList.remove('minimized');if(minBtn)minBtn.textContent='收起';showBtn.style.display='none';};
const rtcUrl=document.getElementById('cvRtcUrl'),rtcGo=document.getElementById('cvRtcConnect'),rtcStop=document.getElementById('cvRtcStop'),rtcFrame=document.getElementById('cvWebrtcFrame'),chip=document.getElementById('cvCameraChip'),info=document.getElementById('cvFrameInfo');
let gen=0;
try{rtcUrl.value=localStorage.getItem('hackflows.cam.url')||'10.174.103.1';}catch{}
const closeRtc=(msg='摄像头未连接')=>{gen++;rtcFrame.removeAttribute('src');rtcFrame.style.opacity='';rtcFrame.style.pointerEvents='';rtcFrame.hidden=true;rtcStop.hidden=true;rtcGo.hidden=false;if(chip)chip.textContent=msg;if(info)info.textContent='尚无画面 · 拖动窗口可移动';};
const openRtc=()=>{const raw=(rtcUrl.value||'').trim();let u;try{u=new URL(/^(?:\\d{1,3}\\.){3}\\d{1,3}$/.test(raw)?'http://'+raw+':8000/':raw);}catch{if(info)info.textContent='IP 或 URL 无效';return;}try{localStorage.setItem('hackflows.cam.url',raw);}catch{}gen++;const ip=/^(?:\\d{1,3}\\.){3}\\d{1,3}$/.test(u.hostname);if(ip&&(u.port==='8000'||!u.port)){const p=new URL('/cam-player.html',location.origin);p.searchParams.set('host',u.hostname);p.searchParams.set('generation',String(gen));rtcFrame.src=p.href;}else{rtcFrame.src=u.href;}rtcFrame.style.opacity='';rtcFrame.style.pointerEvents='';rtcFrame.hidden=false;rtcGo.hidden=true;rtcStop.hidden=false;if(chip)chip.textContent='正在连接…';if(info)info.textContent='直连 '+u.hostname+' · WebRTC';};
window.addEventListener('message',e=>{if(e.origin!==location.origin||e.data?.type!=='hackflows:cam-status'||e.data.generation!==String(gen))return;if(chip)chip.textContent=e.data.live?'实时画面':e.data.retrying?'重连中':e.data.failed?'连接失败':'连接中';if(info&&e.data.message)info.textContent=e.data.message;});
rtcGo?.addEventListener('click',openRtc);
rtcStop?.addEventListener('click',()=>closeRtc('已断开'));
rtcUrl?.addEventListener('keydown',e=>{if(e.key==='Enter')openRtc();});
document.getElementById('cvStop')?.addEventListener('click',()=>closeRtc('已停止'));
})();</script>
<script type="module" src="/vision-assets/vision-panel.js"></script><link rel="stylesheet" href="/elysia-theme.css"><script type="module" src="/elysia-bg.js"></script></body>`)
      .replace(/<a class="hdr-link"[^>]*>.*?<\/a>/,'');
    res.type('html').send(html);
  });
  app.use((req,res)=>demo.emit('request',req,res));
  return server;
}
