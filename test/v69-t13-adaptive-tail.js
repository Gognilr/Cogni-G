'use strict';
const assert=require('assert');
const {selectEvidenceWindow}=require('../dist/services/file-evidence-window');
const epoch=Date.parse('2026-10-01T00:00:00Z');
function fixture(stepMs,count){return {key:Array.from({length:count},(_,i)=>({t:epoch+i*stepMs,at:new Date(epoch+i*stepMs).toISOString(),v:100}))};}
const minute=selectEvidenceWindow(fixture(60_000,2881),['key']);
assert.equal(minute.kind,'tail_steady','T13_MINUTE_TAIL_STEADY');assert.equal(minute.hours,4);
const hourly=selectEvidenceWindow(fixture(3_600_000,49),['key']);
assert.equal(hourly.kind,'tail_steady','T13_HOURLY_TAIL_STEADY');assert.equal(hourly.hours,9);
const daily=selectEvidenceWindow(fixture(86_400_000,21),['key']);
assert.equal(daily.kind,'whole_file','T13_DAILY_HONEST_FALLBACK');assert.match(daily.hint,/24 小时/);assert.match(daily.hint,/10 个点/);
console.log('PASS T13_MINUTE_TAIL_STEADY; T13_HOURLY_TAIL_STEADY; T13_DAILY_HONEST_FALLBACK');
