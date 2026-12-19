const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {resolveBoard,adapt}=require('../boards.cjs');
const boards=['power','control'].map(uuid=>({uuid,parentBoardName:uuid,name:uuid}));
const pages=[{uuid:'A',parentSchematicUuid:'S'}],sch=[{uuid:'S',parentBoardName:'control'}];
test('active board, linked schematic, ambiguous page and panel',()=>{
 assert.equal(resolveBoard(boards,{documentType:3,uuid:'control'}),boards[1]);
 assert.equal(resolveBoard(boards,{documentType:3,uuid:'power'}),boards[0]);
 assert.equal(resolveBoard(boards,{documentType:1,uuid:'A'},pages,sch),boards[1]);
 assert.equal(resolveBoard(boards,{documentType:1,uuid:'X'},pages,sch),undefined);
 assert.equal(resolveBoard(boards,{documentType:26}),undefined);
 assert.equal(resolveBoard([boards[0]],null),boards[0]);
});
test('switching mid export rejects mixed outputs',async()=>{
 const src=adapt(fs.readFileSync(require('path').join(__dirname,'../../viewer-prototype/eda-scripts/export-all.js'),'utf8'));
 const run=new (Object.getPrototypeOf(async()=>{}).constructor)('eda','__CLI__',src);
 let current='control';
 const eda={sys_FileSystem:{existsPathInFileSystem:()=>true},dmt_Project:{waitForReady:async()=>true,getCurrentProjectInfo:()=>({uuid:'project'})},dmt_Pcb:{getAllPcbsInfo:()=>boards},dmt_Schematic:{getAllSchematicsInfo:()=>sch,getAllSchematicPagesInfo:()=>pages},dmt_SelectControl:{getCurrentDocumentInfo:()=>({uuid:current,parentProjectUuid:'project'})},dmt_EditorControl:{waitForDocumentReady:async()=>{}},pcb_ManufactureData:{getGerberFile:()=>{current='power'}}};
 await assert.rejects(run(eda,{args:{tab:'test',expected:'project',pcb:'control',outDir:'fake'}}),/活动 PCB 已切换/);
});

