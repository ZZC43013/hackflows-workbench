const iframe=document.getElementById('viewer');
const row=document.createElement('div');
row.style.cssText='display:flex;align-items:center;gap:8px;color:#68e1ca;font-size:12px';
row.innerHTML='<span role="status">正在识别工程</span><button type="button">重新同步</button>';
document.querySelector('header').append(row);
const [text,refresh]=row.children;
let version, pending=false;
async function poll(force=false){
 if(pending)return;
 pending=true;
 try{
 const r=await fetch('/api/auto',{method:'POST',headers:{'Content-Type':'application/json','X-Hackflows':'1'},body:JSON.stringify({refresh:force})});
 const s=await r.json();
 refresh.disabled=!!s.busy;
 text.textContent=s.message+(s.errors?.length?' · '+s.errors.length+' 项警告':'');
 text.title=s.error||s.errors?.join('\n')||'';
 if(!s.version){iframe.style.visibility='hidden';if(version){iframe.src='about:blank';version=null}return}
 iframe.style.visibility='';
 if(version!==s.version){
   version=s.version;
   iframe.src='/?embed=1&v='+encodeURIComponent(version);
 }
 }catch{ text.textContent='自动导入服务断开' }
 finally{pending=false}
}
refresh.onclick=()=>poll(true);
poll();setInterval(()=>poll(),1000);

