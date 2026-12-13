import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, filter, byMonth, size } from '../site/js/records.mjs';

const rows = [
  { _row: 'r1', date: '2026-11-02', type: 'blood test', title: 'Example blood test', value: '', unit: '', notes: 'fasting', file_id: 'fileA', file_name: 'a.pdf', mime_type: 'application/pdf', size_bytes: '2048', added_at: '2026-11-02T09:00:00Z' },
  { _row: 'r2', date: '2026-12-01', type: 'measurement', title: 'Weight', value: '72', unit: 'kg', notes: '', file_id: '', file_name: '', mime_type: '', size_bytes: '', added_at: '2026-12-01T08:00:00Z' },
  { _row: 'r3', date: '2026-12-05', type: 'video', title: 'Example knee video', value: '', unit: '', notes: 'stairs', file_id: 'gone', file_name: 'k.mp4', mime_type: 'video/mp4', size_bytes: '10', added_at: '2026-12-05T08:00:00Z' },
];
const files = [{ id: 'fileA', name: 'a.pdf', createdTime: '2026-11-02T09:00:00Z' }, { id: 'fileB', name: 'b.jpg', createdTime: '2026-12-06T09:00:00Z' }];

test('join: newest first, files attached, missing and unlisted flagged', () => {
  const { records, unlisted } = join(rows, files);
  assert.deepEqual(records.map((r) => r.id), ['r3', 'r2', 'r1']);
  assert.equal(records[2].file.id, 'fileA');
  assert.equal(records[0].fileMissing, true);
  assert.equal(records[1].fileMissing, false);
  assert.equal(records[1].size, null);
  assert.deepEqual(unlisted.map((f) => f.id), ['fileB']);
});

test('filter by type, dates and text', () => {
  const { records } = join(rows, files);
  assert.deepEqual(filter(records, { type: 'measurement' }).map((r) => r.id), ['r2']);
  assert.deepEqual(filter(records, { from: '2026-12-01', to: '2026-12-04' }).map((r) => r.id), ['r2']);
  assert.deepEqual(filter(records, { text: 'STAIRS' }).map((r) => r.id), ['r3']);
  assert.equal(filter(records, {}).length, 3);
});

test('timeline groups by month, newest first', () => {
  const g = byMonth(join(rows, files).records);
  assert.deepEqual(g.map((x) => [x.label, x.records.length]), [['December 2026', 2], ['November 2026', 1]]);
});

test('sizes', () => {
  assert.equal(size(500), '500 bytes');
  assert.equal(size(2048), '2.0 KB');
  assert.equal(size(3 * 1024 ** 3), '3.0 GB');
  assert.equal(size(null), '');
});

test('only https Drive and Docs links become hrefs', async () => {
  const { driveLink } = await import('../site/js/records.mjs');
  assert.equal(driveLink('https://drive.google.com/file/d/abc/view'), 'https://drive.google.com/file/d/abc/view');
  assert.equal(driveLink('https://docs.google.com/spreadsheets/d/x/edit'), 'https://docs.google.com/spreadsheets/d/x/edit');
  for (const bad of ['javascript:alert(1)', 'http://drive.google.com/x', 'https://drive.google.com.example.org/x', 'https://example.org/', '', undefined]) assert.equal(driveLink(bad), null, String(bad));
});

test('demo Open shows only types that cannot run on the origin (MET-1)', async () => {
  const { safeOpenType } = await import('../site/js/records.mjs');
  for (const t of ['image/png', 'image/jpeg', 'video/mp4', 'audio/mpeg', 'application/pdf', 'text/plain']) assert.equal(safeOpenType(t), t);
  for (const t of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/xml', 'application/javascript', '', undefined, 'IMAGE/SVG+XML; charset=utf-8']) assert.equal(safeOpenType(t), 'application/octet-stream', String(t));
});
