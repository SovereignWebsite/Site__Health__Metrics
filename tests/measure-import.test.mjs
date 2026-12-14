// CSV import of measurements: the mapping to and from this site's rows, de-duplication against what is already in
// the details sheet, large and malformed files, and the batched write. Fictional data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../site/api/v0/v0.4/g17/v0.10.0/index.mjs';
import { createFakeGoogle } from '../site/js/fake-google.mjs';
import { createMetricsDrive, MAX_ROWS } from '../site/js/drive-files.mjs';
import { join } from '../site/js/records.mjs';
import { plan, rowsFor, existingEntries, measureOf, localDay, IMPORT_NOTE } from '../site/js/measure-import.mjs';

async function signedIn() {
  const g = createFakeGoogle();
  const session = createSession({ clientId: 'test-client', account: 'verified',
    hosts: ['www.googleapis.com', 'sheets.googleapis.com'], env: { gis: g.gis, fetch: g.fetch } });
  await session.grant(['appdata', 'file']);
  const drive = createMetricsDrive(session, { sleep: async () => {} });
  await drive.setup();
  return { g, drive };
}
const records = async (drive) => { const { rows, files } = await drive.list(); return join(rows, files).records; };
const NOW = new Date('2026-12-14T12:00:00Z');

test('a plain file: rows are Measurement records with the measure\'s label, unit and day', () => {
  const p = plan('Date,Weight (kg),Steps\n2026-12-01,72.4,8400\n2026-12-02,72.1,\n', [], { now: NOW });
  assert.equal(p.error, null);
  assert.equal(p.entries.length, 3);
  const rows = rowsFor(p.entries);
  assert.deepEqual(rows[0], { date: '2026-12-01', type: 'measurement', title: 'Weight', value: '72.4', unit: 'kg', notes: IMPORT_NOTE });
  assert.ok(rows.some((r) => r.title === 'Steps' && r.value === '8400' && r.unit === 'steps a day'));
  for (const r of rows) assert.equal(r.date, localDay(p.entries[rows.indexOf(r)].observedAt));
});

test('pounds are converted to kilograms, on the measure\'s step', () => {
  const p = plan('date,weight (lb)\n2026-12-01,160\n', [], { now: NOW });
  assert.equal(rowsFor(p.entries)[0].value, '72.6');
});

test('a value already in the sheet (typed or imported) is left out, on the same day only', async () => {
  const { drive } = await signedIn();
  await drive.add({ date: '2026-12-01', type: 'measurement', title: 'Weight', value: '72.4', unit: 'kg' });
  await drive.add({ date: '2026-12-02', type: 'measurement', title: 'weight', value: '72.1', unit: 'KG' }); // case does not matter
  await drive.add({ date: '2026-12-03', type: 'other', title: 'Weight', value: '71.9', unit: 'kg' }); // not a measurement
  const p = plan('Date,Weight\n2026-12-01,72.4\n2026-12-02,72.1\n2026-12-03,71.9\n2026-12-04,72.4\n', await records(drive), { now: NOW });
  assert.equal(p.duplicates, 2);
  assert.deepEqual(rowsFor(p.entries).map((r) => r.date), ['2026-12-03', '2026-12-04']);
  // Importing the same file twice adds nothing the second time.
  await drive.addMany(rowsFor(p.entries));
  const again = plan('Date,Weight\n2026-12-01,72.4\n2026-12-02,72.1\n2026-12-03,71.9\n2026-12-04,72.4\n', await records(drive), { now: NOW });
  assert.equal(again.entries.length, 0);
  assert.equal(again.duplicates, 4);
});

test('existing records: only catalogue measures with a day and a number count', () => {
  const rs = [
    { date: '2026-12-01', type: 'measurement', title: 'Weight', value: '72', unit: 'kg' },
    { date: '2026-12-01', type: 'measurement', title: 'Weight', value: '', unit: 'kg' },
    { date: '2026-12-01', type: 'measurement', title: 'Weight', value: 'about 72', unit: 'kg' },
    { date: 'yesterday', type: 'measurement', title: 'Weight', value: '72', unit: 'kg' },
    { date: '2026-12-01', type: 'measurement', title: 'Blood pressure', value: '120', unit: 'mmHg' },
  ];
  assert.equal(existingEntries(rs).length, 1);
  assert.equal(measureOf(rs[4]), null);
  assert.equal(localDay(existingEntries(rs)[0].observedAt), '2026-12-01');
});

test('malformed: an unclosed quote refuses the whole file, nothing imported', () => {
  const p = plan('Date,Weight\n2026-12-01,72\n2026-12-03,"72\n', [], { now: NOW });
  assert.match(p.error, /never closed/);
  assert.equal(p.entries.length, 0);
});

test('malformed: formulas, text and a future date are skipped with reasons, never written', () => {
  const p = plan('Date,Weight\n2026-12-01,=HYPERLINK("https://example.org","72")\n2026-12-02,seventy\n2099-01-01,72\n2026-12-03,72\n', [], { now: NOW });
  const rows = rowsFor(p.entries);
  assert.ok(rows.every((r) => !/HYPERLINK|seventy|=/.test(r.value)));
  assert.ok(p.skipped.length >= 3);
  assert.ok(p.skipped.some((s) => /not a number/.test(s.reason)));
  assert.ok(p.skipped.some((s) => /future/.test(s.reason)));
  assert.deepEqual(rows.map((r) => [r.date, r.value]), [['2026-12-03', '72']]);
});

test('malformed: no date column, no measure, an empty file, binary bytes: an error, nothing to import', () => {
  for (const text of ['Weight\n72\n', 'Date,Mood\n2026-12-01,good\n', '', '\u0000\u0001\u0002ÿ\n\u0000']) {
    const p = plan(text, [], { now: NOW });
    assert.ok(p.error, JSON.stringify(text));
    assert.equal(p.entries.length, 0);
  }
});

test('ambiguous dates wait for the person to choose the format', () => {
  const text = 'Date,Weight\n03/04/2026,72\n05/06/2026,71\n';
  const p = plan(text, [], { now: NOW });
  assert.ok(p.ambiguous);
  assert.equal(p.entries.length, 0);
  assert.equal(rowsFor(plan(text, [], { now: NOW, dateFormat: 'dmy' }).entries)[0].date, '2026-04-03');
  assert.equal(rowsFor(plan(text, [], { now: NOW, dateFormat: 'mdy' }).entries)[0].date, '2026-03-04');
});

test('large: more than 5,000 rows are capped, quickly; over 2 MB is refused', () => {
  const lines = ['Date,Weight,Resting heart rate'];
  const start = Date.UTC(2010, 0, 1);
  for (let i = 0; i < 6000; i++) lines.push(`${new Date(start + i * 86400000).toISOString().slice(0, 10)},${(60 + (i % 400) / 10).toFixed(1)},${50 + (i % 40)}`);
  const t0 = performance.now();
  const p = plan(lines.join('\n'), [], { now: NOW });
  const ms = performance.now() - t0;
  assert.ok(p.capped);
  assert.equal(p.rows, 5000);
  assert.equal(p.entries.length, 10000);
  assert.ok(ms < 3000, `planned in ${Math.round(ms)} ms`);
  const big = plan('Date,Weight\n' + '2026-12-01,72\n'.repeat(160000), [], { now: NOW });
  assert.match(big.error, /larger than 2 MB/);
});

test('large and crafted: long and quote-heavy cells stay fast (the HC61-1 shape)', () => {
  const evil = [
    'Date,Weight\n2026-12-01,' + '1'.repeat(200000) + '\n',
    'Date,Weight\n2026-12-01,"' + '""'.repeat(200000) + '"\n',
    'Date,Weight\n' + ('2026-12-01,' + ' '.repeat(5000) + '72\n').repeat(100),
    'Date,Weight\n' + '0'.repeat(150000) + ',72\n',
  ];
  for (const text of evil) {
    const t0 = performance.now();
    const p = plan(text, [], { now: NOW });
    const ms = performance.now() - t0;
    assert.ok(ms < 2000, `planned in ${Math.round(ms)} ms`);
    assert.ok(rowsFor(p.entries).every((r) => r.value.length <= 10));
  }
});

test('addMany: checks every row first, writes in chunks of 500, in order', async () => {
  const { drive } = await signedIn();
  const rows = Array.from({ length: 1201 }, (_, i) => ({ date: '2026-12-01', type: 'measurement', title: 'Steps', value: String(i), unit: 'steps a day', notes: IMPORT_NOTE }));
  const written = await drive.addMany(rows);
  assert.equal(written.length, 1201);
  const got = await records(drive);
  assert.equal(got.length, 1201);
  assert.deepEqual(got.map((r) => Number(r.value)).sort((a, b) => a - b).slice(0, 3), [0, 1, 2]);
  // One bad row: nothing is written.
  await assert.rejects(drive.addMany([{ date: '2026-12-02', type: 'measurement', title: 'Steps', value: '1' }, { date: 'bad', type: 'measurement', title: 'x' }]), /date/i);
  assert.equal((await records(drive)).length, 1201);
  await assert.rejects(drive.addMany(Array.from({ length: MAX_ROWS + 1 }, () => rows[0])), /At most/);
});
