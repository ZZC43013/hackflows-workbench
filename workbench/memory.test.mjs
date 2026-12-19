import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {readBundle} from '../workbench-3d/demo/server.mjs'
import {openMemory} from './memory.mjs'
import * as voice from './voice.mjs'

test('回放隔离、证据截止、重启、去重与换点',t=>{
  const dir=mkdtempSync(join(tmpdir(),'hf-data-'))
  const file=join(dir,'memory.sqlite')
  let db=openMemory(file)
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
  const b=readBundle('hackflows')
  const load=name=>JSON.parse(readFileSync(new URL('../team-kit/samples/'+name+'.json',import.meta.url)))
  const low=load('reset_low')
  const sid=db.ingest(b,low)
  assert.equal(db.ingest(b,low),sid)
  assert.equal(db.read(sid,{all:true}).length,13)
  assert.equal(db.read(sid,{until:12,ref:'TP4'}).some(e=>e.kind==='measurement'),false)
  assert.equal(db.read(sid,{after:12}).length,1)
  const normal=db.ingest(b,load('normal')),missing=db.ingest(b,load('missing'))
  db.close()
  db=openMemory(file)
  const packet=id=>db.context(id,'查询 TP4')
  assert.equal(packet(normal).events.at(-1).data.value,3.28)
  assert.equal(packet(missing).events.at(-1).data.code,'TIMEOUT')
  assert.equal(packet(sid).events.at(-1).data.value,0.02)
  assert.equal(packet(sid).point.net,'RST')
  assert.equal(packet(sid).previous,null)
  low.at(-1).data.value=8
  assert.throws(()=>db.ingest(b,low),/冲突/)
  low.forEach(e=>e.session_id='late')
  low.at(-2).data.ref='TP3'
  assert.equal(packet(db.ingest(b,low)).events.some(e=>e.kind==='measurement'),false)
  const {id}=db.start(b,true)
  db.append(id,{key:'1',kind:'note',source:'operator',ref:'TP4',data:'待复查'})
  const next=db.start(b,true).id
  assert.equal(db.context(next,'上次记录 TP4').previous.events[0].data,'待复查')
  assert.equal(packet(next).events.length,0)
  assert.deepEqual(Object.keys(voice),['mountVoice'])

  const times=[]
  for(let i=0;i<500;i++){
    const start=performance.now()
    JSON.stringify(packet(sid))
    times.push(performance.now()-start)
  }
  console.log('500 local packets, p95 ms:',times.sort((a,b)=>a-b)[474])
})
