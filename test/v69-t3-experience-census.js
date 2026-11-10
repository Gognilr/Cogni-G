'use strict';
const fs=require('fs'),path=require('path'),Database=require('better-sqlite3');
const {app}=require('electron');
app.setPath('userData',fs.mkdtempSync('E:/CogniG-scratch/v69-t3-readonly-census-'));
app.whenReady().then(()=>{
 const roots=[['active',path.join(process.env.APPDATA,'工智策')],['N1-inactive-archive','E:/CogniG-scratch/n1r2-testdata-userdata-20261022']];
 const aliases=/(?:MAT_\d+|FIELD_[A-F0-9]{8,}|F_[A-F0-9]{8,}|PROC_[A-Za-z0-9]+|Node_[A-Za-z0-9]+|Fluid_[A-Za-z0-9]+|产品_\d+)/i;
 const results=[];
 for(const [scope,dir] of roots)for(const file of ['chemical-decision.db','chemical-decision-archive.db']){
  const target=path.join(dir,file);if(!fs.existsSync(target))continue;
  const db=new Database(target,{readonly:true,fileMustExist:true});
  const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('expert_experiences','experience_drafts')").all();
  for(const {name} of tables){
   const rows=db.prepare('SELECT * FROM '+name).all();
   const hits=rows.filter(row=>aliases.test(JSON.stringify(row)));
   results.push({scope,file,table:name,total:rows.length,alias_row_count:hits.length,ids:hits.map(row=>row.id)});
  }
  db.close();
 }
 const folder='docs/V6.9/取证/20261022-T3-别名';fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'readonly-census.json'),JSON.stringify(results,null,2));
 console.log(JSON.stringify(results,null,2));
 app.exit(results.some(row=>row.alias_row_count)?1:0);
}).catch(error=>{console.error(error);app.exit(1);});
