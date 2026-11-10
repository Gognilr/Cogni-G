'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),Database=require('better-sqlite3');
const {app}=require('electron');
const {PairingReadBudget}=require('../dist/services/pairing-read-budget');
const busy=()=>{const end=performance.now()+20;while(performance.now()<end){};};
app.whenReady().then(async()=>{
 const dir=fs.mkdtempSync('E:/CogniG-scratch/v69-t24-consistency-');app.setPath('userData',dir);
 const db=new Database(path.join(dir,'fixture.db'));db.exec('CREATE TABLE source(value INTEGER);INSERT INTO source VALUES(1)');
 let budget=new PairingReadBudget(db);busy();await budget.checkpoint();console.log('PASS T24_UNCHANGED_READ_YIELDS');
 budget=new PairingReadBudget(db);busy();setImmediate(()=>db.exec('UPDATE source SET value=2'));
 await assert.rejects(()=>budget.checkpoint(),e=>e.errorCode==='PAIRING_SOURCE_CHANGED_RETRY','T24_SAME_CONNECTION_WRITE_REFUSES_STALE_EVIDENCE');
 console.log('PASS T24_SAME_CONNECTION_WRITE_REFUSES_STALE_EVIDENCE');
 const other=new Database(path.join(dir,'fixture.db'));budget=new PairingReadBudget(db);busy();setImmediate(()=>other.exec('UPDATE source SET value=3'));
 await assert.rejects(()=>budget.checkpoint(),e=>e.errorCode==='PAIRING_SOURCE_CHANGED_RETRY','T24_OTHER_CONNECTION_WRITE_REFUSES_STALE_EVIDENCE');other.close();
 console.log('PASS T24_OTHER_CONNECTION_WRITE_REFUSES_STALE_EVIDENCE');
 budget=new PairingReadBudget(db);busy();let operation;db.transaction(()=>{operation=budget.checkpoint();})();
 await assert.rejects(()=>operation,/PAIRING_YIELD_INSIDE_TRANSACTION/,'T24_NO_YIELD_INSIDE_WRITE_TRANSACTION');
 console.log('PASS T24_NO_YIELD_INSIDE_WRITE_TRANSACTION');db.close();app.exit(0);
}).catch(e=>{console.error(e);app.exit(1);});
