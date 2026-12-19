export function resolveView(components,item){
  const {surface,net}=item
  const [ref,suffix]=String(item.ref||'').trim().toUpperCase().split(/[.:]/)
  if(!['3d','pcb','schematic'].includes(surface))throw Error('不支持的视图 '+surface)
  const part=components.find(c=>c.designator===ref)
  const requested=String(item.pad??'').trim()||suffix
  const matches=(part?.pins||[]).filter(p=>net&&p.net===net&&p.padNumber!=null&&String(p.padNumber).trim())
  const candidates=[...new Set(matches.map(p=>String(p.padNumber)))]
  if(!candidates.length)throw Error('网表中未找到 '+ref+' 与 '+(net||'指定网络')+' 的连接')
  if(!requested&&candidates.length!==1)throw Error(ref+' 的 '+net+' 有多个焊盘，请指定 '+candidates.join('、'))
  const pad=requested||candidates[0]
  if((suffix&&suffix!==pad)||!candidates.includes(pad))throw Error('网表无法核对 '+ref+'.'+pad+' / '+net)
  return {...item,ref,pad}
}
