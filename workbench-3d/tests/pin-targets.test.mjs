import test from 'node:test'
import assert from 'node:assert/strict'
import {resolveView} from '../resolve-view.mjs'
import {probePins} from '../../viewer-prototype/public/probe-points.mjs'
const components=[
  {designator:'TP2',layer:1,pins:[{padNumber:'1',net:'V',layer:12,x:25,y:64}]},
  {designator:'U5',layer:1,pins:[{padNumber:5,net:'V',layer:1,x:15.05,y:19.299},{padNumber:2,net:'G',layer:1,x:15.999,y:16.7}]}
]
test('missing pad is inferred only for an unambiguous matching net',()=>{
  const view={surface:'3d',ref:'TP2',net:'V'}
  assert.equal(resolveView(components,view).pad,'1')
  assert.equal(resolveView(components,{...view,ref:'U5',pad:5}).pad,'5')
  assert.throws(()=>resolveView(components,{...view,ref:'U5',pad:'2'}))
  assert.throws(()=>resolveView(components,{...view,net:'G'}))
  const board=structuredClone(components)
  board[1].pins[1].net='V'
  assert.throws(()=>resolveView(board,{...view,ref:'U5'}))
})
test('exact pad coordinates and duplicate ID exclusion',()=>{
  const pcb={netsData:{units:'mm',components:structuredClone(components)}}
  assert.deepEqual(probePins(pcb).map(p=>[p.id,p.net,p.x_mm,p.y_mm]),[['U5.5','V',15.05,19.299],['U5.2','G',15.999,16.7]])
  const pins=pcb.netsData.components[1].pins
  pins.push({...pins[0],x:40})
  assert.deepEqual(probePins(pcb).map(p=>p.id),['U5.2'])
})
