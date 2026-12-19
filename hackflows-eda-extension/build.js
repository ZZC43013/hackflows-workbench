const Zip=require('../viewer-prototype/node_modules/adm-zip');
const fs=require('node:fs');
const zip=new Zip();
const meta=require('./extension.json');
zip.addFile('extension.json',Buffer.from(JSON.stringify(meta,null,2)));
const entry=fs.readFileSync(__dirname+'/index.js','utf8');
new (require('node:vm').Script)(entry);
zip.addFile('dist/index.js',Buffer.from(entry));
zip.writeZip(__dirname+'/Hackflows-Bridge.eext');
