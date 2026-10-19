'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'src/repositories/rule-repository.ts'), 'utf8');
const start = source.indexOf('  listExpertExperiences(');
const end = source.indexOf('  getExpertExperienceDetail(', start);
assert.ok(start >= 0 && end > start, 'G3 fixture must locate the production experience query');
const query = source.slice(start, end);
assert.match(query, /source_task_id\s+IS\s+NOT\s+NULL[\s\S]*?source_task\.process_code\s*=\s*\?/i,
  'G3_TASK_EXPERIENCE_USES_SOURCE_TASK_PROCESS: derived experience must follow its source task process');
assert.match(query, /applicability_scope\s*=\s*'ALL'/i,
  'G3_ONLY_EXPLICIT_ALL_CROSSES_PROCESSES');
assert.match(query, /applicability_scope\s*=\s*'PROCESS'[\s\S]*?applicable_process_code\s*=\s*\?/i,
  'G3_PROCESS_SCOPE_MATCHES_SELECTED_PROCESS');
assert.match(source, /countUnscopedManualExperiences\(params:\s*\{\s*enabled:\s*true\s*\}\)/,
  'G3_UNSCOPED_MANUAL_COUNT_IS_ENABLED_AND_AGGREGATED');
assert.match(source, /data\.applicability_scope\s*!==\s*'PROCESS'[\s\S]*?必须显式选择适用工艺/,
  'G3_MANUAL_CREATE_REQUIRES_EXPLICIT_SCOPE');
console.log('PASS G3_MANUAL_EXPERIENCE_PROCESS_ISOLATION_CONTRACT');
