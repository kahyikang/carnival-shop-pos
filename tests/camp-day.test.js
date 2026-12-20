import test from 'node:test';
import assert from 'node:assert/strict';
import {campDayFor} from '../docs/camp-day.js';

test('camp days switch at Malaysian midnight during 23–26 December 2026', () => {
  for (const [instant, expected] of [
    ['2026-12-22T15:59:59Z', null],
    ['2026-12-22T16:00:00Z', 1],
    ['2026-12-23T16:00:00Z', 2],
    ['2026-12-24T16:00:00Z', 3],
    ['2026-12-25T16:00:00Z', 4],
    ['2026-12-26T15:59:59Z', 4],
    ['2026-12-26T16:00:00Z', null],
    ['2027-12-23T00:00:00Z', null],
  ]) {
    assert.equal(campDayFor(new Date(instant)), expected, instant);
  }
});
