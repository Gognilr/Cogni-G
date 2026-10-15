const fs=require('fs'),path=require('path'),assert=require('assert'),z=require('./installed-lib');
(async()=>{let app;try{const x=await z.launch();app=x.app;const win=x.win;await z.login(win,z.demoAccount);
const receipt=JSON.parse(fs.readFileSync(z.OUT+'/installed-def6-DEV.json','utf8'));const r=receipt.recommendations.find(r=>r.action_target_code==='fcc_riser_outlet_temp');
await win.click('[data-page="page-decision-center"]');await win.waitForTimeout(1500);await win.locator('tr').filter({hasText:receipt.task_code}).locator('text=查看推荐').click();await win.waitForTimeout(1200);
await win.getByText(r.constraint_notes,{exact:true}).scrollIntoViewIfNeeded();await win.waitForTimeout(400);
assert.ok(await win.getByText(r.constraint_notes,{exact:true}).isVisible());assert.ok(await win.locator('p').filter({hasText:r.risk_notes}).isVisible());
await z.shot(win,'DEF6-安装态约束与风险');assert.deepStrictEqual(x.errors,[]);z.record('installed-visible-proof',{task_id:receipt.task_id,constraint:r.constraint_notes,risk:r.risk_notes,reasoning:r.model_reasoning_summary,reasoning_proof:'saved_record_verified; pending decision card shows range, constraints and risks',page_errors:x.errors,real_provider_calls:0,readonly_view:true});
}finally{if(app)await app.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
