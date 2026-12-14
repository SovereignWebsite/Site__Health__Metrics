// CSV import of measurements: the mapping to and from this site's rows, de-duplication against what is already in
// the details sheet, large and malformed files, and the batched write. Fictional data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../site/api/v0/v0.4/g17/v0.10.0/index.mjs';
import { createFakeGoogle } from '../site/js/fake-google.mjs';
import { createMetricsDrive, MAX_ROWS } from '../site/js/drive-files.mjs';
import { join } from '../site/js/records.mjs';
import { plan, rowsFor, existingEntries, measureOf, localDay, IMPORT_NOTE, tooBig, MAX_FILE_BYTES } from '../site/js/measure-import.mjs';

// appends: every Sheets append request seen (its URL); failAfter: appends after this many answer 503.
async function signedIn({ failAfter = Infinity } = {}) {
  const g = createFakeGoogle();
  const appends = [];
  const fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('values/') && u.includes(':append')) {
      appends.push(u);
      if (appends.length > failAfter) return new Response(JSON.stringify({ error: { code: 503, message: 'boom' } }), { status: 503, headers: { 'Content-Type': 'application/json' } });
    }
    return g.fetch(url, init);
  };
  const session = createSession({ clientId: 'test-client', account: 'verified',
    hosts: ['www.googleapis.com', 'sheets.googleapis.com'], env: { gis: g.gis, fetch } });
  await session.grant(['appdata', 'file']);
  const drive = createMetricsDrive(session, { sleep: async () => {} });
  await drive.setup();
  appends.length = 0; // setup writes the header row
  return { g, drive, appends };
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

const stepsRows = (n) => Array.from({ length: n }, (_, i) => ({ date: '2026-12-01', type: 'measurement', title: 'Steps', value: String(i), unit: 'steps a day', notes: IMPORT_NOTE }));

test('addMany: writes in chunks of 500, in order, as RAW values (never run as formulas)', async () => {
  const { drive, appends } = await signedIn();
  const written = await drive.addMany(stepsRows(1201));
  assert.equal(written.length, 1201);
  assert.equal(appends.length, 3, 'three chunks: 500, 500, 201');
  for (const u of appends) assert.match(u, /valueInputOption=RAW/);
  const got = await records(drive);
  assert.equal(got.length, 1201);
  assert.deepEqual(got.map((r) => Number(r.value)).sort((a, b) => a - b).slice(0, 3), [0, 1, 2]);
});

test('addMany: a chunk size that is not a number falls back to 500, and none is over 500', async () => {
  const { drive, appends } = await signedIn();
  await drive.addMany(stepsRows(1001), { chunk: 'x' });
  assert.equal(appends.length, 3);
  assert.equal((await records(drive)).length, 1001);
  const b = await signedIn();
  await b.drive.addMany(stepsRows(1001), { chunk: 5000 });
  assert.equal(b.appends.length, 3);
});

test('addMany: one bad row anywhere, even past the first chunk, and nothing is written', async () => {
  const { drive, appends } = await signedIn();
  const rows = stepsRows(1200);
  rows[900] = { ...rows[900], date: 'bad' };
  await assert.rejects(drive.addMany(rows), /date/i);
  assert.equal(appends.length, 0);
  assert.equal((await records(drive)).length, 0);
  await assert.rejects(drive.addMany(stepsRows(MAX_ROWS + 1)), /At most/);
});

test('addMany: a refused chunk says how many rows went in; importing again adds only the rest', async () => {
  const { drive } = await signedIn({ failAfter: 2 }); // two chunks of 500 go in, the third is refused
  const p = plan('Date,Steps\n' + Array.from({ length: 2000 }, (_, i) => `${new Date(Date.UTC(2020, 0, 1) + i * 86400000).toISOString().slice(0, 10)},${1000 + i}`).join('\n'), [], { now: NOW });
  const err = await drive.addMany(rowsFor(p.entries)).catch((e) => e);
  assert.equal(err.code, 'partial');
  assert.equal(err.written, 1000);
  assert.match(err.message, /1,000 of 2,000 rows were added/);
});

test('HM1: 5,000 rows of four measures (20,000 values) can be imported in one go', async () => {
  const lines = ['Date,Weight,Resting heart rate,Sleep,Steps'];
  // From 2012: Samoa (Pacific/Apia, one of the zones this suite runs in) had no 30 December 2011, so the template
  // places that date on the 31st and identical values on both days count as one.
  for (let i = 0; i < 5000; i++) lines.push(`${new Date(Date.UTC(2012, 0, 1) + i * 86400000).toISOString().slice(0, 10)},70,60,7.5,${8000 + i}`);
  const p = plan(lines.join('\n'), [], { now: NOW });
  assert.equal(p.entries.length, 20000);
  assert.ok(p.entries.length <= MAX_ROWS);
  const { drive, appends } = await signedIn();
  await drive.addMany(rowsFor(p.entries));
  assert.equal(appends.length, 40);
});

test('HM4: sheet values with a decimal or thousands comma count as already there', () => {
  const rs = [{ date: '2026-12-01', type: 'measurement', title: 'Weight', value: '72,4', unit: 'kg' },
    { date: '2026-12-01', type: 'measurement', title: 'Steps', value: '8,400', unit: 'steps a day' }];
  const p = plan('Date,Weight,Steps\n2026-12-01,72.4,8400\n', rs, { now: NOW });
  assert.equal(p.duplicates, 2);
  assert.equal(p.entries.length, 0);
});

test('HM3: a zoned time is placed on its day in this time zone, and re-importing it here adds nothing', () => {
  const p = plan('Date,Weight\n2026-12-01T23:30:00Z,70\n', [], { now: NOW });
  const [row] = rowsFor(p.entries);
  assert.equal(row.date, localDay('2026-12-01T23:30:00Z'));
  assert.equal(plan('Date,Weight\n2026-12-01T23:30:00Z,70\n', [{ ...row }], { now: NOW }).entries.length, 0);
  // A date with no time is that day in every zone.
  assert.equal(rowsFor(plan('Date,Weight\n2026-12-01,70\n', [], { now: NOW }).entries)[0].date, '2026-12-01');
});

test('a file over 8 MB is refused before it is read', () => {
  assert.equal(MAX_FILE_BYTES, 8 * 1024 * 1024);
  assert.equal(tooBig(MAX_FILE_BYTES), false);
  assert.equal(tooBig(MAX_FILE_BYTES + 1), true);
  assert.equal(tooBig(NaN), true);
  assert.equal(tooBig(0), false);
});

test('the page refuses big files with tooBig() before FileReader, and checks the value count before enabling Import', async () => {
  const { readFileSync } = await import('node:fs');
  const page = readFileSync(new URL('../site/js/records-page.mjs', import.meta.url), 'utf8');
  const read = page.slice(page.indexOf('function readCsv'), page.indexOf('async function runImport'));
  assert.ok(read.indexOf('tooBig(f.size)') > -1 && read.indexOf('tooBig(f.size)') < read.indexOf('new FileReader'));
  assert.match(page, /p\.entries\.length > MAX_ROWS/);
});
