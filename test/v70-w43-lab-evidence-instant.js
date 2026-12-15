'use strict';
// 只测纯转换，不打开库、文件回执、实际训练入口或模型。
const assert = require('node:assert/strict');
const { resolveLabEvidenceInstant: resolve } = require('../dist/services/lab-evidence-instant');
const SH = 'Asia/Shanghai', JP = 'Asia/Tokyo', UTC = 'UTC';
let positives = 0, negatives = 0;
function pass(raw, zone, at, offset, basis) {
  const actual = resolve(raw, zone);
  assert.deepEqual(actual, {ok:true, observedAt:at, rawSampledAt:raw, sourceTimezone:zone ?? null,
    offsetMinutes:offset, basis});
  assert.equal(new Date(at).toISOString(), at);
  positives++;
}
function refuse(raw, zone, reason) {
  assert.deepEqual(resolve(raw, zone), {ok:false, reason}, String(raw) + ' / ' + String(zone));
  negatives++;
}
const utc = '2026-01-01T00:00:00.000Z';
for (const [raw,offset] of [
  ['2026-01-01T00:00Z',0],['2026-01-01T00:00:00+00:00',0],
  ['2026-01-01T08:00:00+08:00',480],['2026-01-01 09:00+0900',540],
  ['2026-01-01T05:45:00+05:45',345],['2025-12-31T20:30:00-03:30',-210],
  ['2026-01-01T14:00:00+1400',840],['2025-12-31T12:00-12:00',-720]
]) pass(raw, undefined, utc, offset, 'OFFSET');
for (const [local,zone,offset,suffix] of [
  ['2026-01-01 08:00',SH,480,'+0800'],['2026-01-01T09:00:00',JP,540,'+09:00'],
  ['2026-01-01T00:00',UTC,0,'Z']
]) {
  pass(local,zone,utc,offset,'DECLARED_ZONE');
  pass(local+suffix,zone,utc,offset,'OFFSET_AND_ZONE');
}
pass('2024-03-01T00:01:02.037+08:00',SH,'2024-02-29T16:01:02.037Z',480,'OFFSET_AND_ZONE');
pass('2000-02-29T00:00:00.7Z',undefined,'2000-02-29T00:00:00.700Z',0,'OFFSET');
pass('2026-01-01 00:00:00.04',JP,'2025-12-31T15:00:00.040Z',540,'DECLARED_ZONE');
// 不能把历史夏令时硬套成当前标准偏移。切换前最后一毫秒和切换后第一毫秒连续。
for (const [raw,zone,instant,offset] of [
  ['1991-04-14T01:59:59.999',SH,'1991-04-13T17:59:59.999Z',480],
  ['1991-04-14T03:00:00',SH,'1991-04-13T18:00:00.000Z',540],
  ['1948-05-01T23:59:59.999',JP,'1948-05-01T14:59:59.999Z',540],
  ['1948-05-02T01:00:00',JP,'1948-05-01T15:00:00.000Z',600]
]) pass(raw,zone,instant,offset,'DECLARED_ZONE');
for (const [zone,gap,fold,a,b] of [
  [SH,'1991-04-14T02:30','1991-09-15T01:30','+08:00','+09:00'],
  [JP,'1948-05-02T00:30','1948-09-12T00:30','+09:00','+10:00']
]) {
  for (const suffix of ['',a,b]) {
    refuse(gap+suffix,zone,'NONEXISTENT_TIME');
    refuse(fold+suffix,zone,'AMBIGUOUS_TIME');
  }
}
// 原文件只有固定偏移、没有声明地区时，不凭系统时区把它变成重叠墙钟。
pass('1991-09-15T01:30+09:00',undefined,'1991-09-14T16:30:00.000Z',540,'OFFSET');
pass('1991-09-15T01:30+08:00',undefined,'1991-09-14T17:30:00.000Z',480,'OFFSET');
for (const raw of [null,undefined,'']) refuse(raw,UTC,'MISSING_TIME');
for (const raw of [0,44000,new Date(0),{},' ', '2026-01-01','01/02/2026 03:04','2026-01-01T00:00:00.1234Z',
  '0000-01-01T12:00','2023-02-29T00:00Z','1900-02-29T00:00','2024-02-30T10:10:00',
  '2026-13-01T12:30','2026-00-01T12:30','2026-01-00T12:30','2026-04-31T12:30',
  '2026-01-01T24:00','2026-01-01T23:60','2026-01-01T23:59:60','2026-01-01T00:00ZZ',
  '2026-01-01T00:00:00+08:00Z','2026-01-01T00:00:00+8','2026-01-01T00:00Z\n'])
  refuse(raw,UTC,'INVALID_TIME');
for (const raw of ['2026-01-01T00:00:00','2026-01-01 08:00']) refuse(raw,undefined,'MISSING_ZONE');
for (const suffix of ['-00:00','-0000','+08:60','+24:00','+14:01','-14:30'])
  refuse('2026-01-01T10:30'+suffix,undefined,'INVALID_OFFSET');
for (const zone of ['', null, false, 'CST', 'UTC+8', 'asia/shanghai', 'Asia/Tokyo ', 'Not/AZone'])
  refuse('2026-01-01T00:00Z',zone,'UNSUPPORTED_ZONE');
for (const [raw,zone] of [['2026-01-01T00:00Z',SH],['2026-01-01T00:00+09:00',UTC],
  ['2026-01-01T00:00+0800',JP],['1991-06-30T12:00+08:00',SH],['1948-06-30T12:00+09:00',JP]])
  refuse(raw,zone,'OFFSET_CONFLICT');
refuse('0001-01-01T00:00+01:00',undefined,'OUT_OF_RANGE');
refuse('9999-12-31T23:59-01:00',undefined,'OUT_OF_RANGE');
console.log('W4-3 lab instant PASS', {positives,negatives,host:Intl.DateTimeFormat().resolvedOptions().timeZone});
