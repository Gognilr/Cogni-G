'use strict';
const L = require('./lib');
(async () => {
  L.killApp();
  const { app, win } = await L.launch();
  await L.login(win);
  const r = await win.evaluate(async () => window.api.sandbox.enter({ cloneProduction: true }));
  console.log('ENTER ' + JSON.stringify(r));
  await new Promise(res => setTimeout(res, 15000));
  await app.close().catch(() => {}); L.killApp();
  const fs = require('fs');
  console.log('FLAG ' + fs.existsSync(L.UD + '\.sandbox-active') + ' SANDBOX_DB ' + fs.existsSync(L.UD + '\sandbox\chemical-decision.db'));
})().catch(e => { console.error(e && e.stack); L.killApp(); process.exit(2); });
