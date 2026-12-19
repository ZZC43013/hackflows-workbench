// Coordinates only. These checks never confer reference-board expectations.
export function probePoints(pcb){
  const nets=pcb?.netsData
  if(nets?.units!=='mm'||!Array.isArray(pcb.pnp)||!Array.isArray(nets.components))return []
  const points=[]
  for(const c of nets.components){
    const id=c.designator
    if(!/^TP[1-9]\d*$/.test(id)||c.layer!==1||c.pins?.length!==1||c.nets?.length!==1||!c.nets[0]||c.pins[0].net!==c.nets[0])continue
    const rows=pcb.pnp.filter(row=>row.Designator===id)
    if(rows.length!==1||nets.components.filter(item=>item.designator===id).length!==1)continue
    const row=rows[0]
    if(row.Layer!=='T'||!/^TESTPOINT/i.test(row.Footprint))continue
    const matches=(axis,value)=>Number.isFinite(value)&&Math.abs(Number(String(row['Mid '+axis]).replace(/mm$/i,''))-value)<0.05
    if(matches('X',c.x)&&matches('Y',c.y))points.push({id,net:c.nets[0],x_mm:c.x,y_mm:c.y})
  }
  return points
}

// Use the current PCB's explicit top-side pad coordinates, never a component center.
export function probePins(pcb){
  const nets=pcb?.netsData
  if(nets?.units!=='mm'||!Array.isArray(nets.components))return []
  const pins=new Map()
  for(const c of nets.components){
    const ref=c.designator
    if(c.layer!==1||!ref||/^TP\d+$/i.test(ref))continue
    for(const p of c.pins||[]){
      const pad=String(p.padNumber??'').trim()
      if(!pad||![1,12].includes(p.layer)||!Number.isFinite(p.x)||!Number.isFinite(p.y))continue
      const id=(ref+'.'+pad).toUpperCase()
      pins.set(id,pins.has(id)?null:{id,ref,pin:pad,net:p.net||'',x_mm:p.x,y_mm:p.y})
    }
  }
  return [...pins.values()].filter(Boolean)
}
