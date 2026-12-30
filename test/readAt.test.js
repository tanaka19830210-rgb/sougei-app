/* 利用予定を読んだ日時：表示の形と、月曜の読みこみが止まったときの見分け */

import test from 'node:test';
import assert from 'node:assert/strict';
import { whenWords, oldestReadAt, isStale } from '../js/core/readAt.js';

test('読んだ日時：日本の時刻で出す。いちばん古いものを使う', () => {
  assert.equal(whenWords('2026-12-30T14:11+09:00'), '12/30（水）14:11');
  assert.equal(whenWords(''), '');
  assert.equal(oldestReadAt([null, { readAt: '2027-01-04T08:16+09:00' }, { readAt: '2026-12-28T08:16+09:00' }, {}]), '2026-12-28T08:16+09:00');
  assert.equal(oldestReadAt([null, {}]), '');
});

test('読みこみが止まったか：月曜の10時をすぎても、前の週に読んだままなら知らせる', () => {
  const last = '2026-12-30T14:11+09:00';                     /* 水曜に読んだ */
  assert.equal(isStale(last, '2027-01-03T23:59+09:00'), false, '日曜の夜まで');
  assert.equal(isStale(last, '2027-01-04T09:59+09:00'), false, '月曜の朝は、まだ待つ');
  assert.equal(isStale(last, '2027-01-04T10:00+09:00'), true, '月曜の10時をすぎた');
  assert.equal(isStale('2027-01-04T08:16+09:00', '2027-01-04T10:00+09:00'), false);
  assert.equal(isStale('2027-01-04T08:16+09:00', '2027-01-10T20:00+09:00'), false);
  assert.equal(isStale('2027-01-04T00:05+09:00', '2027-01-06T12:00+09:00'), false, '月曜になってすぐ読んだもの');
  assert.equal(isStale('', '2027-01-06T12:00+09:00'), false, '日時が分からないときは知らせない');
});
