// The Drive and Sheets flow against the in-memory twin, through the real g17 session (vendored, unchanged).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../site/api/v0/v0.4/g17/v0.10.0/index.mjs';
import { createFakeGoogle } from '../site/js/fake-google.mjs';
import { createMetricsDrive, details, CHUNK, STATE_FILE } from '../site/js/drive-files.mjs';
import { join } from '../site/js/records.mjs';

async function signedIn(opts) {
  const g = createFakeGoogle(opts);
  const session = createSession({ clientId: 'test-client', account: 'verified',
    hosts: ['www.googleapis.com', 'sheets.googleapis.com'], env: { gis: g.gis, fetch: g.fetch } });
  await session.grant(['appdata', 'file']);
  const drive = createMetricsDrive(session, { sleep: async () => {} });
  return { g, session, drive };
}
const file = (n, name = 'example.bin', type = 'application/octet-stream') => new File([new Uint8Array(n).map((_, i) => i % 251)], name, { type });
const input = { date: '2026-12-10', type: 'video', title: 'Example knee video', notes: 'fictional' };

test('one consent: the five scopes, no more', async () => {
  const { session } = await signedIn();
  assert.deepEqual(session.scopes().sort(), ['email', 'https://www.googleapis.com/auth/drive.appdata', 'https://www.googleapis.com/auth/drive.file', 'openid', 'profile']);
  assert.equal(session.email(), 'demo.person@example.org');
});

test('setup makes the folder, the sheet inside it and the app data file once', async () => {
  const { g, drive, session } = await signedIn();
  const s = await drive.setup();
  const folder = g.files.get(s.folderId), sheet = g.files.get(s.sheetId);
  assert.equal(folder.name, 'Health metrics');
  assert.equal(sheet.name, 'Health metrics details');
  assert.deepEqual(sheet.parents, [s.folderId]);
  assert.equal([...g.files.values()].filter((f) => f.name === STATE_FILE && f.space === 'appdata').length, 1);
  const again = await createMetricsDrive(session).setup();
  assert.deepEqual(again, s);
  assert.equal(g.files.size, 3);
  assert.deepEqual(g.sheets.get(s.sheetId).tabs[0].rows[0], ['_row', 'date', 'type', 'title', 'value', 'unit', 'notes', 'file_id', 'file_name', 'mime_type', 'size_bytes', 'added_at']);
});

test('setup finds the folder and sheet again when the app data file is gone', async () => {
  const { g, drive, session } = await signedIn();
  const s = await drive.setup();
  for (const [id, f] of g.files) if (f.space === 'appdata') g.files.delete(id);
  assert.deepEqual(await createMetricsDrive(session).setup(), s);
});

test('a large file goes up in chunks, then its row is written', async () => {
  const { g, drive } = await signedIn();
  await drive.setup();
  const seen = [];
  const big = file(CHUNK * 2 + 1000, 'knee.mp4', 'video/mp4');
  const row = await drive.add(input, { file: big, onProgress: (n, t) => seen.push([n, t]) });
  const puts = g.log.filter((l) => l.method === 'PUT');
  assert.equal(puts.length, 3);
  assert.deepEqual(seen.at(-1), [big.size, big.size]);
  const stored = g.files.get(row.file_id);
  assert.equal(stored.data.length, big.size);
  assert.equal(stored.data[CHUNK + 5], (CHUNK + 5) % 251);
  assert.equal(stored.mimeType, 'video/mp4');
  assert.equal(stored.appProperties.hm, 'file');
  const { rows, files } = await drive.list();
  const { records, unlisted } = join(rows, files);
  assert.equal(records.length, 1);
  assert.equal(records[0].file.id, row.file_id);
  assert.equal(records[0].size, big.size);
  assert.equal(unlisted.length, 0);
});

test('a dropped chunk is resumed from where Drive says it reached', async () => {
  const { g, drive } = await signedIn();
  await drive.setup();
  g.setDrop(2);
  const row = await drive.add(input, { file: file(CHUNK + 10) });
  assert.equal(g.files.get(row.file_id).data.length, CHUNK + 10);
  assert.ok(g.log.some((l) => l.method === 'PUT'));
});

test('an empty file and a record with no file', async () => {
  const { g, drive } = await signedIn();
  await drive.setup();
  const r1 = await drive.add({ ...input, type: 'other', title: 'Empty' }, { file: file(0, 'empty.txt', 'text/plain') });
  assert.equal(g.files.get(r1.file_id).data.length, 0);
  const r2 = await drive.add({ date: '2026-12-11', type: 'measurement', title: 'Weight', value: '72', unit: 'kg' });
  assert.equal(r2.file_id, '');
  assert.equal((await drive.list()).rows.length, 2);
});

test('cancel stops the upload and writes no row', async () => {
  const { drive } = await signedIn();
  await drive.setup();
  const c = new AbortController();
  await assert.rejects(drive.add(input, { file: file(CHUNK * 2), signal: c.signal, onProgress: (n) => { if (n > 0) c.abort(); } }), { code: 'cancelled' });
  assert.equal((await drive.list()).rows.length, 0);
});

test('delete moves the file to the trash and removes only its row', async () => {
  const { g, drive } = await signedIn();
  await drive.setup();
  const a = await drive.add({ ...input, title: 'A' }, { file: file(10) });
  await drive.add({ ...input, title: 'B' });
  const c = await drive.add({ ...input, title: 'C' });
  const rows = (await drive.list()).rows;
  const rowA = rows.find((r) => r.title === 'A');
  await drive.remove({ rowId: rowA._row, fileId: a.file_id });
  assert.equal(g.files.get(a.file_id).trashed, true);
  const left = (await drive.list()).rows.map((r) => r.title);
  assert.deepEqual(left, ['B', 'C']);
  assert.ok(c);
});

test('a file whose row was never written is listed as unlisted, and can be given details', async () => {
  const { drive } = await signedIn();
  await drive.setup();
  const meta = await drive.upload(file(5, 'scan.png', 'image/png'));
  let { rows, files } = await drive.list();
  assert.equal(join(rows, files).unlisted[0].id, meta.id);
  await drive.add({ date: '2026-12-01', type: 'scan', title: 'Example scan' }, { existingFile: meta });
  ({ rows, files } = await drive.list());
  assert.equal(join(rows, files).unlisted.length, 0);
});

test('remove everything trashes the folder and deletes the app data file', async () => {
  const { g, drive } = await signedIn();
  const s = await drive.setup();
  await drive.add(input, { file: file(3) });
  await drive.removeAll();
  assert.equal(g.files.get(s.folderId).trashed, true);
  assert.equal([...g.files.values()].filter((f) => f.space === 'appdata').length, 0);
});

test('the token is only ever sent to Google API hosts', async () => {
  const { g, drive } = await signedIn();
  await drive.setup();
  await drive.add(input, { file: file(100) });
  await drive.list();
  const hosts = new Set(g.log.map((l) => l.host));
  for (const h of hosts) assert.ok(['www.googleapis.com', 'sheets.googleapis.com', 'openidconnect.googleapis.com'].includes(h), h);
});

test('details are checked; formulas stay text', async () => {
  assert.throws(() => details({ ...input, date: '10/12/2026' }), { code: 'date' });
  assert.throws(() => details({ ...input, type: 'x' }), { code: 'type' });
  assert.throws(() => details({ ...input, title: '  ' }), { code: 'title' });
  const { g, drive } = await signedIn();
  const s = await drive.setup();
  await drive.add({ ...input, notes: '=IMPORTXML("https://example.org","//a")' });
  assert.equal(g.sheets.get(s.sheetId).tabs[0].rows[1][6], '=IMPORTXML("https://example.org","//a")');
  assert.ok(g.log.filter((l) => l.path.includes(':append')).length >= 1);
});

test('two deletes started together remove exactly their own rows (M1)', async () => {
  const { drive } = await signedIn();
  await drive.setup();
  for (const t of ['A', 'B', 'C', 'D']) await drive.add({ ...input, title: t });
  const rows = (await drive.list()).rows;
  const id = (t) => rows.find((r) => r.title === t)._row;
  await Promise.all([drive.remove({ rowId: id('A') }), drive.remove({ rowId: id('B') })]);
  assert.deepEqual((await drive.list()).rows.map((r) => r.title), ['C', 'D']);
});

test('a sheet changed by someone else during a delete is reported, not hidden', async () => {
  const { g, drive } = await signedIn();
  const s = await drive.setup();
  for (const t of ['A', 'B']) await drive.add({ ...input, title: t });
  const rows = (await drive.list()).rows;
  const tab = g.sheets.get(s.sheetId).tabs[0];
  // Another writer appends a row between the delete and the re-read.
  const origSplice = tab.rows.splice.bind(tab.rows);
  tab.rows.splice = (...a) => { const r = origSplice(...a); tab.rows.push(['intruder', '2026-12-12', 'other', 'X']); return r; };
  await assert.rejects(drive.remove({ rowId: rows[0]._row }), { code: 'sheet_changed' });
});

test('an expired upload address gives a plain message', async () => {
  const { g, drive } = await signedIn();
  await drive.setup();
  const realFetch = g.fetch;
  let started = false;
  const session2 = createSession({ clientId: 'test-client', account: 'verified', env: { gis: g.gis, fetch: async (url, init) => {
    if (String(url).includes('upload_id=') && init?.method === 'PUT') { if (!started) { started = true; return new Response(JSON.stringify({ error: { message: 'gone' } }), { status: 404 }); } }
    return realFetch(url, init);
  } } });
  await session2.grant(['appdata', 'file']);
  const d2 = createMetricsDrive(session2, { sleep: async () => {} });
  await d2.setup();
  await assert.rejects(d2.add(input, { file: file(10) }), { message: 'The upload address expired. Add the file again.' });
});

test('the upload check (Q1) passes on the twin and reports no token or upload address', async () => {
  const { runUploadCheck } = await import('../site/js/q1-check.mjs');
  const { g, session } = await signedIn();
  const lines = [];
  const r = await runUploadCheck(session, (l) => lines.push(l));
  assert.equal(r.multiChunk, 'passed');
  assert.equal(r.cancel, 'passed');
  const text = lines.join('\n');
  assert.match(text, /Location readable/);
  assert.doesNotMatch(text, /fake-token|upload_id/);
  assert.ok([...g.files.values()].filter((f) => f.name === 'q1-upload-check-fictional.bin').every((f) => f.trashed));
  assert.equal([...g.sheets.values()][0].tabs[0].rows.length, 1);
});

test('stay signed in (persist device): a kept sign-in resumes after a restart and still reaches the folder and sheet; sign out clears it', async () => {
  const g = createFakeGoogle();
  const store = () => { const m = new Map(); return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  const device = store(); const tab = store(); const storage = device.m;
  const keys = new Map(); const tabKeys = { get: async (n) => keys.get(n), put: async (n, p) => { keys.set(n, p); }, remove: async (n) => { keys.delete(n); }, delete: async (n) => { keys.delete(n); } };
  const make = () => createSession({ clientId: 'test-client', account: 'verified', persist: 'device', env: { gis: g.gis, fetch: g.fetch, deviceStorage: device, tabStorage: tab, tabKeys } });
  const first = make();
  await first.grant(['appdata', 'file']);
  const s1 = await createMetricsDrive(first).setup();
  assert.ok(storage.size >= 1, 'something kept in this browser');
  assert.equal(tab.m.size, 0, 'nothing in the tab storage');
  assert.ok([...storage.keys()].every((k) => k.startsWith('g17.device.v1.')), 'kept under the device name');
  assert.ok(![...storage.values()].some((v) => v.includes('fake-token')), 'the token is sealed, not in clear');
  const reloaded = make();
  const back = await reloaded.resume();
  assert.equal(back?.email, 'demo.person@example.org');
  assert.ok(reloaded.has('appdata') && reloaded.has('file'));
  assert.deepEqual(await createMetricsDrive(reloaded).setup(), s1);
  await reloaded.signOut();
  assert.equal(storage.size, 0, 'sign out removes the kept entry');
  assert.equal(await make().resume(), null);
});
