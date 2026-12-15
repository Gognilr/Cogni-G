'use strict';
const assert = require('node:assert/strict');

// buildWorld's real scale-up builder deliberately reuses identical basis snapshots.
// Change a synthetic measurement for every case; never erase earlier task evidence.
function freshGraphTask(world) {
  const change = world.db.prepare(`UPDATE task_process_metric_values SET actual_value=actual_value+0.125
    WHERE task_id=? AND field_code='s42f_temp'`).run(world.baseTask.id);
  assert.equal(change.changes,1,'expected one synthetic basis observation');
  const created = world.create();
  assert.equal(created.reused,false,'each scenario must own an independent task snapshot');
  const id = created.task_id;
  assert.equal(world.db.prepare('SELECT COUNT(*) AS n FROM recommendations WHERE task_id=?').get(id).n,0);
  return id;
}
module.exports={freshGraphTask};
