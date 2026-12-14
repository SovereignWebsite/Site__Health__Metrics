// The measurements chart: the series from this site's Measurement records (through the template's timeline()) and
// its layout. Fictional data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { measureSeries, layout } from '../site/js/measure-chart.mjs';

const rec = (date, title, value, unit, type = 'measurement') => ({ date, type, title, value, unit });

test('series: only catalogue Measurement records with a number, per measure, oldest first, on their own day', () => {
  const s = measureSeries([
    rec('2026-12-01', 'Weight', '72.4', 'kg'),
    rec('2026-11-20', 'Weight', '73', 'kg'),
    rec('2026-12-02', 'Steps', '8,400', 'steps a day'),
    rec('2026-12-03', 'Weight', '71', 'kg', 'scan'),
    rec('2026-12-03', 'Weight', 'n/a', 'kg'),
    rec('2026-12-03', 'Blood pressure', '120', 'mmHg'),
    rec('2026-12-04', 'Weight', '=1+1', 'kg'),
  ]);
  assert.deepEqual([...s.keys()].sort(), ['steps_per_day', 'weight_kg']);
  assert.deepEqual(s.get('weight_kg').map((p) => [p.day, p.value]), [['2026-11-20', 73], ['2026-12-01', 72.4]]);
  assert.deepEqual(s.get('steps_per_day').map((p) => p.value), [8400]);
});

test('series: two readings on one day both count', () => {
  const s = measureSeries([rec('2026-12-01', 'Weight', '72', 'kg'), rec('2026-12-01', 'Weight', '71.8', 'kg')]);
  assert.equal(s.get('weight_kg').length, 2);
});

test('series: nothing to draw from no measurements', () => {
  assert.equal(measureSeries([]).size, 0);
  assert.equal(measureSeries([rec('2026-12-01', 'Example note', '', '', 'symptom note')]).size, 0);
});

test('layout: inside the box, oldest left, highest top, ticks labelled; one point is centred', () => {
  const pts = [{ at: '2026-11-20T12:00:00.000Z', day: '2026-11-20', value: 73 }, { at: '2026-12-01T12:00:00.000Z', day: '2026-12-01', value: 72.4 }];
  const L = layout(pts, { width: 640, height: 240 });
  for (const d of L.dots) { assert.ok(d.x >= 52 && d.x <= 628); assert.ok(d.y >= 12 && d.y <= 212); }
  assert.ok(L.dots[0].x < L.dots[1].x);
  assert.ok(L.dots[0].y < L.dots[1].y, 'the higher value is drawn higher');
  assert.match(L.path, /^M[\d.]+ [\d.]+ L[\d.]+ [\d.]+$/);
  assert.ok(L.yTicks.length >= 2 && L.xTicks.length === 2);
  assert.equal(L.min, 72.4); assert.equal(L.max, 73);
  const one = layout([pts[0]]);
  assert.equal(one.dots[0].x, 340);
  assert.equal(layout([]).dots.length, 0);
  assert.deepEqual(L.xTicks.map((t) => t.anchor), ['start', 'end']);
});

test('layout: a narrow chart asks for fewer date labels', () => {
  const pts = Array.from({ length: 10 }, (_, i) => ({ at: new Date(Date.UTC(2026, 0, 1 + i * 7, 12)).toISOString(), day: `d${i}`, value: 70 + i }));
  assert.equal(layout(pts, { width: 320, ticks: 3 }).xTicks.length, 3);
  assert.equal(layout(pts, { width: 640 }).xTicks.length, 5);
  for (const d of layout(pts, { width: 320, ticks: 3 }).dots) assert.ok(d.x >= 52 && d.x <= 308);
});

test('layout: the path holds only numbers and M/L, whatever the records say', () => {
  const s = measureSeries([rec('2026-12-01', 'Weight', '72', 'kg'), rec('2026-12-02', 'Weight', '"/><script>', 'kg'), rec('2026-12-03', 'Weight', '74', 'kg')]);
  const L = layout(s.get('weight_kg'));
  assert.match(L.path, /^[ML\d. ]+$/);
  for (const t of [...L.xTicks, ...L.yTicks]) assert.match(t.label, /^[\d.\-]+$/);
});
