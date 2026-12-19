import {createLocateTool} from './agent-tool.mjs';
const base='http://127.0.0.1:18456';
try {
 const r=await fetch(base+'/exports/active/manifest.json',{signal:AbortSignal.timeout(3000)});
 if(!r.ok)throw Error('请等待快照导入');
 const locate=createLocateTool(await r.json(),base+'/api/eda');
 const result=await locate({ref:process.argv[2]});
 console.log(JSON.stringify(result));
 if(result.state!=='selected')process.exitCode=1;
}catch(e){console.error(e.message);process.exitCode=1}
