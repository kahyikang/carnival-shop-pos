import test from 'node:test';
import assert from 'node:assert/strict';
import {campDayFor,campDayFromDate,dateForCampDay,malaysiaDateValue} from '../docs/camp-day.js';
import {saleTimeRange} from '../docs/sale-records.js';

test('each editable camp date maps to its stored day and back',()=>{
  for(const day of [1,2,3,4])assert.equal(campDayFromDate(dateForCampDay(day)),day);
  assert.equal(malaysiaDateValue(new Date('2026-12-22T16:00:00Z')),'2026-12-23');
  assert.equal(campDayFromDate('2026-12-22'),null);
  assert.equal(campDayFromDate('2026-12-27'),null);
});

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

test('sales time ranges follow Malaysian clock boundaries within each calendar day',()=>{
  for(const [timestamp,range] of [
    ['2026-12-22T15:59:59Z','night'],
    ['2026-12-22T16:00:00Z','morning'],
    ['2026-12-22T21:59:59Z','morning'],
    ['2026-12-23T04:59:59Z','morning'],
    ['2026-12-23T05:00:00Z','afternoon'],
    ['2026-12-23T10:59:59Z','afternoon'],
    ['2026-12-23T11:00:00Z','night'],
    ['2026-12-24T15:50:00Z','night'],
    ['2026-12-24T16:00:00Z','morning'],
  ])assert.equal(saleTimeRange(timestamp),range,timestamp);
});
