import {DatabaseSync} from 'node:sqlite'
import {createHash,randomUUID} from 'node:crypto'
import {mkdirSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {homedir} from 'node:os'

const json=JSON.stringify
const digest=data=>createHash('sha256').update(json(data)).digest('hex')
const defaultPath=join(process.env.LOCALAPPDATA||homedir(),'Hackflows','memory.sqlite')
export function openMemory(path=defaultPath){
  mkdirSync(dirname(path),{recursive:true})
  const db=new DatabaseSync(path)
  db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON")
  db.exec([
    'CREATE TABLE IF NOT EXISTS boards(id TEXT PRIMARY KEY, design TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, board TEXT REFERENCES boards(id), started INTEGER, label TEXT)',
    'CREATE TABLE IF NOT EXISTS events(cursor INTEGER PRIMARY KEY, sid TEXT REFERENCES sessions(id), key TEXT, time INTEGER, kind TEXT, source TEXT, ref TEXT, body TEXT, UNIQUE(sid,key))',
    'CREATE INDEX IF NOT EXISTS history ON events(sid,kind,ref,cursor)'
  ].join(';'))
  const query=sql=>db.prepare(sql)
  const cache=new Map()
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE')
    try{const result=fn();db.exec('COMMIT');return result}
    catch(e){db.exec('ROLLBACK');throw e}
  }
  function start(bundle,verified,label=''){
    const {project}=bundle.manifest,p=bundle.pcbs[0]
    const design={project:project.uuid,pcb:p.uuid,components:p.netsData?.components||[],bom:p.bom||[],points:verified?bundle.testPoints:[]}
    if(!design.project||!design.pcb)throw Error('工程标识缺失')
    const board=digest(design),id=label?digest([board,label]):randomUUID()
    cache.set(board,design)
    query('INSERT OR IGNORE INTO boards VALUES(?,?)').run(board,json(design))
    query('INSERT OR IGNORE INTO sessions VALUES(?,?,?,?)').run(id,board,Date.now(),label)
    return {id,board}
  }
  function append(sid,e){
    const body=json(e)
    const old=query('SELECT cursor,body FROM events WHERE sid=? AND key=?').get(sid,e.key)
    if(old){
      if(old.body!==body)throw Error('事件编号冲突')
      return old.cursor
    }
    return query('INSERT INTO events(sid,key,time,kind,source,ref,body) VALUES(?,?,?,?,?,?,?)')
      .run(sid,e.key,Date.now(),e.kind,e.source,e.ref||null,body).lastInsertRowid
  }
  function sessions(sid){
    return query("SELECT s.*,count(e.cursor) AS total FROM sessions s JOIN events e ON e.sid=s.id AND e.kind IN ('measurement','note','analysis','error') WHERE s.board=(SELECT board FROM sessions WHERE id=?) GROUP BY s.id ORDER BY s.started DESC").all(sid)
  }
  function read(sid,{ref='',after=0,until=Number.MAX_SAFE_INTEGER,limit=30,all=false}={}){
    const filter=all?'':" AND kind IN ('measurement','error','note','analysis','observation')"
    const rows=query("SELECT cursor,time,body FROM events WHERE sid=? AND cursor>? AND cursor<=? AND (?='' OR ref=?)"+filter+' ORDER BY cursor DESC LIMIT ?')
      .all(sid,after,until,ref,ref,limit)
    return rows.reverse().map(({cursor,time,body})=>({...JSON.parse(body),cursor,time}))
  }
  function context(sid,command,selected){
    const row=query('SELECT board FROM sessions WHERE id=?').get(sid)
    if(!row)throw Error('调试会话不存在')
    const {components,bom,points}=cache.get(row.board)||JSON.parse(query('SELECT design FROM boards WHERE id=?').get(row.board).design)
    const upper=command.toUpperCase()
    const ref=components.find(c=>upper.split(/[^A-Z0-9]+/).includes(c.designator))?.designator||selected||''
    const point=points.find(p=>p.designator===ref)
    const part=components.find(p=>p.designator===ref)
    const net=point?.net||part?.nets?.find(n=>n&&command.includes(n))
    const related=net?components.filter(c=>c.nets?.includes(net)).map(c=>c.designator):[]
    const until=query('SELECT max(cursor) n FROM events WHERE sid=?').get(sid).n||0
    const previous=/上次|上一轮|上一次/.test(command)?sessions(sid).find(s=>s.id!==sid&& !s.label):null
    const history=id=>read(id,{ref,limit:12}).map(({cursor,time,kind,source,ref,data,raw,confirmedAt})=>({cursor,time:confirmedAt||raw?.ts_ms||time,kind,source,ref,data:kind==='analysis'?data.reply.slice(0,500):data}))
    const status=ref?query("SELECT cursor,body FROM events WHERE sid=? AND ref IS NULL AND kind IN ('observation','error') ORDER BY cursor DESC LIMIT 4").all(sid).map(({cursor,body})=>{
      const e=JSON.parse(body)
      return {cursor,type:e.raw?.type||e.kind,source:e.source,data:e.data}
    }):[]
    const measurements=query(
      "SELECT e.cursor,e.sid,e.time,e.body FROM events e JOIN sessions s ON s.id=e.sid " +
      "WHERE s.board=? AND s.label IS NULL AND e.kind='measurement' AND e.source='live' " +
      "ORDER BY e.cursor DESC LIMIT 20"
    ).all(row.board).reverse().map(({cursor,sid:esid,time,body})=>{
      const {ref:mref,data,confirmedAt}=JSON.parse(body)
      return {cursor,sid:esid,time:confirmedAt||time,source:'live',ref:mref,data}
    })
    return {schema:'hackflows.context.v1',sid,board:row.board,until,ref,point,nets:part?.nets,related,status,
      bom:bom.find(b=>b.Designator?.split(/[,，\s]+/).includes(ref)),
      events:history(sid),measurements,previous:previous?{sid:previous.id,events:history(previous.id)}:null}
  }
  function ingest(bundle,rows){
    if(!rows.length||rows.some(r=>r.session_id!==rows[0].session_id||r.board_id!=='hackflows-v0.6'||r.source!=='mock'))throw Error('仅允许同会话参考板回放')
    return transaction(()=>{
      const {id}=start(bundle,true,rows[0].session_id)
      let focus,confirmed,last=0
      for(const r of rows){
        if(!Number.isInteger(r.seq)||r.seq<=last)throw Error('序号无效')
        const gap=r.seq!==last+1
        if(gap)focus=confirmed=null
        last=r.seq
        const {ref,value}=r.data
        let kind='observation'
        if(r.type==='focus.changed'){focus=ref;confirmed=null}
        if(r.type==='probe.confirmed')confirmed=focus===ref?r.seq:null
        if(r.type==='meter.reading'){
          kind=confirmed&&focus===ref&&ref&&Number.isFinite(value)&&r.data.valid!==false?'measurement':'sample'
        }
        if(r.type==='device.error')kind='error'
        append(id,{key:String(r.seq),kind,source:'mock',ref:kind==='sample'?null:ref,data:r.data,raw:r,gap,confirmed})
        if(['measurement','sample','error'].includes(kind))confirmed=null
      }
      return id
    })
  }
  function topology(board){
    const {components,bom,points}=cache.get(board)
    const parts=new Map()
    for(const b of bom)for(const id of b.Designator?.split(/[,，\s]+/)||[])parts.set(id,b['Manufacturer Part']||b.Value||b.Comment)
    return {points,parts:components.map(c=>[c.designator,parts.get(c.designator),
      c.pins.filter(p=>p.net).map(p=>[p.padNumber,p.net])])}
  }
  return {start,append,read,sessions,context,topology,ingest,transaction,close:()=>db.close()}
}
