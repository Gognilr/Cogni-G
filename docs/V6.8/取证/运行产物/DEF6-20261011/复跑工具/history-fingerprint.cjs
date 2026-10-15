const fs=require('fs'),crypto=require('crypto');
const root='E:/GitHub/Cogni-G',out=root+'/docs/V6.8/取证/运行产物/DEF6-20261011';
const Database=require(root+'/node_modules/better-sqlite3');
const db=new Database('C:/Users/Administrator/AppData/Roaming/工智策/chemical-decision.db',{readonly:true,fileMustExist:true});
const data={tasks:db.prepare('SELECT id,task_status FROM analysis_tasks WHERE id IN (2652,2653) ORDER BY id').all(),recommendations:db.prepare('SELECT * FROM recommendations WHERE task_id IN (2652,2653) ORDER BY id').all(),drafts:db.prepare('SELECT * FROM experience_drafts WHERE source_task_id=2652 ORDER BY id').all()};
db.close();
const result={sha256:crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex'),task_count:data.tasks.length,recommendation_count:data.recommendations.length,draft_count:data.drafts.length,key_fields_read:false};
const phase=process.argv[2];if(!['before','after'].includes(phase))throw Error('phase required');
fs.writeFileSync(out+'/history-'+phase+'.json',JSON.stringify(result,null,2));
if(phase==='after'){
  const before=JSON.parse(fs.readFileSync(out+'/history-before.json','utf8'));
  if(before.sha256!==result.sha256)throw Error('Protected historical results changed');
}
console.log(JSON.stringify(result));
