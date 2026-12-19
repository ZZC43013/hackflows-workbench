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
  const root = fixtureRoot || path.join(fs.mkdtempSync(path.join(os.tmpdir(),'hf-workbench-')), 'exports');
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
  app.use(express.json());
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

  for(const file of ['probe-controller.js','probe-mesh.js','tutorial-steps.js'])
    app.get('/probes/'+file,(_,res)=>res.sendFile(path.join(repo,'probe-tutorial/public',file)));
  app.get('/live/',(_,res)=>{
    const html=fs.readFileSync(path.join(repo,'viewer-prototype/public/console.html'),'utf8')
      .replace(/<iframe id="viewer"[^>]*><\/iframe>/,'<div id="model-slot"></div>')
      .replace('src="/console.js"','src="/workbench-3d/live.js"')
      .replace(/<a class="hdr-link"[^>]*>.*?<\/a>/,'<a class="hdr-link" href="/demo/">模拟联调 ↗</a>');
    res.type('html').send(html);
  });
  app.use((req,res)=>demo.emit('request',req,res));
  return server;
}
