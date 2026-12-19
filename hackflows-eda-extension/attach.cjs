// Call after express.json() and before the workbench SPA fallback.
const install=require('./eda-bridge.js');
module.exports=function attach(app,express,exportsRoot,port=18456,folder="hackflows"){
  const router=express.Router();
  router.locals=app.locals;
  const sync=install(router,exportsRoot,Date.now,folder);
  app.get('/api/eda/events',router);
  app.post(['/api/eda/status','/api/eda/circuit','/api/eda/locate'],router);
  return require('./hub.cjs')(express,sync,port);
};
