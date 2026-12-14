// drive-files.mjs: the person's Health metrics in their own Google Drive.
//
//   Drive (scope drive.file, so only what this site made):
//     folder "Health metrics"                  appProperties hm=folder
//       each uploaded file                     appProperties hm=file, hmRow=<row id>
//       sheet "Health metrics details"         appProperties hm=details; tab "data", column A "_row" (g17 sheets)
//   App data (scope drive.appdata): health-metrics.json = { version, folderId, sheetId }
//
// Every request goes through the g17 session's fetch (api/v0/v0.4, the template's frozen API), so the token is only ever sent
// to www.googleapis.com and sheets.googleapis.com. Sheet values are written RAW by g17: never run as formulas.
// No AI, no server of ours, nothing kept in browser storage.
import { createAppData, createSheets } from '../api/v0/v0.4/g17/v0.10.0/index.mjs';

const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
export const STATE_FILE = 'health-metrics.json';
export const FOLDER_NAME = 'Health metrics';
export const SHEET_TITLE = 'Health metrics details';
export const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const COLUMNS = Object.freeze(['date', 'type', 'title', 'value', 'unit', 'notes', 'file_id', 'file_name', 'mime_type', 'size_bytes', 'added_at']);
export const TYPES = Object.freeze(['blood test', 'scan', 'video', 'image', 'symptom note', 'measurement', 'other']);
// 8 MiB: a multiple of 256 KiB, as Drive asks for every chunk but the last.
export const CHUNK = 8 * 1024 * 1024;
export const MAX_TRIES = 5;
export const MAX_ROWS = 20000; // the most rows addMany writes at once: a CSV import's 5,000 rows of up to four measures
const FILE_FIELDS = 'id,name,mimeType,size,createdTime,webViewLink,webContentLink,appProperties,trashed';
const ID = /^[A-Za-z0-9_-]{10,200}$/;

export class MetricsError extends Error {
  constructor(message, { code = 'metrics', status } = {}) { super(message); this.name = 'MetricsError'; this.code = code; if (status !== undefined) this.status = status; }
}
async function ok(res, what) {
  if (res.ok) return res;
  let msg = '';
  try { msg = (await res.json())?.error?.message || ''; } catch { /* no JSON body */ }
  throw new MetricsError(`${what}: Google answered ${res.status}${msg ? `: ${msg}` : ''}`, { code: 'google', status: res.status });
}
const checkId = (id, what) => { if (!ID.test(String(id))) throw new MetricsError(`not a Drive id: ${what}`, { code: 'bad_id' }); return id; };
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, max);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Check and tidy the details a person typed. Throws a MetricsError naming the field. */
export function details(input = {}) {
  const d = {
    date: clean(input.date, 10), type: clean(input.type, 40), title: clean(input.title, 200).trim(),
    value: clean(input.value, 40).trim(), unit: clean(input.unit, 40).trim(), notes: clean(input.notes, 5000),
  };
  if (!DAY.test(d.date) || Number.isNaN(Date.parse(`${d.date}T00:00:00Z`))) throw new MetricsError('Give the date as a day (YYYY-MM-DD).', { code: 'date' });
  if (!TYPES.includes(d.type)) throw new MetricsError('Choose a type from the list.', { code: 'type' });
  if (!d.title) throw new MetricsError('Give it a title.', { code: 'title' });
  return d;
}

/**
 * createMetricsDrive(session, { now, sleep }) : session is a g17 createSession() holding appdata and file.
 */
export function createMetricsDrive(session, { now = () => new Date(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const appData = createAppData(session);
  const sheets = createSheets(session);
  let state = null; // { version, folderId, sheetId }
  const f = (url, init) => session.fetch(url, init);
  const json = { 'Content-Type': 'application/json; charset=UTF-8' };

  async function findByRole(role) {
    const u = new URL(DRIVE);
    u.searchParams.set('q', `appProperties has { key='hm' and value='${role}' } and trashed = false`);
    u.searchParams.set('fields', 'files(id,name)');
    u.searchParams.set('spaces', 'drive');
    const res = await ok(await f(u.href), `find ${role}`);
    return (await res.json()).files?.[0]?.id ?? null;
  }
  async function exists(id) {
    const res = await f(`${DRIVE}/${encodeURIComponent(checkId(id, 'file'))}?fields=id,trashed`);
    if (res.status === 404) return false;
    await ok(res, 'check a file');
    return !(await res.json()).trashed;
  }
  async function makeFolder() {
    const res = await ok(await f(`${DRIVE}?fields=id`, { method: 'POST', headers: json, body: JSON.stringify({ name: FOLDER_NAME, mimeType: FOLDER_MIME, appProperties: { hm: 'folder' } }) }), 'make the folder');
    return (await res.json()).id;
  }
  async function makeSheet(folderId) {
    const t = await sheets.create(SHEET_TITLE, COLUMNS.map((name) => ({ name })));
    const id = checkId(t.id, 'sheet');
    const p = await ok(await f(`${DRIVE}/${encodeURIComponent(id)}?fields=parents`), 'read the sheet\'s folder');
    const parents = (await p.json()).parents ?? [];
    const u = new URL(`${DRIVE}/${encodeURIComponent(id)}`);
    u.searchParams.set('addParents', folderId);
    if (parents.length) u.searchParams.set('removeParents', parents.join(','));
    u.searchParams.set('fields', 'id');
    await ok(await f(u.href, { method: 'PATCH', headers: json, body: JSON.stringify({ appProperties: { hm: 'details' } }) }), 'move the sheet into the folder');
    return id;
  }

  /** Find (or make, the first time) the folder, the sheet and the app data file. Call after the grant. */
  async function setup() {
    let s = null;
    try { s = await appData.read(STATE_FILE); } catch (e) { if (e?.status !== 404) throw e; }
    let folderId = s?.folderId && ID.test(s.folderId) && await exists(s.folderId) ? s.folderId : null;
    let sheetId = s?.sheetId && ID.test(s.sheetId) && await exists(s.sheetId) ? s.sheetId : null;
    folderId ??= await findByRole('folder') ?? await makeFolder();
    sheetId ??= await findByRole('details') ?? await makeSheet(folderId);
    if (s?.folderId !== folderId || s?.sheetId !== sheetId || s?.version !== 1) await appData.write(STATE_FILE, { version: 1, folderId, sheetId });
    state = { version: 1, folderId, sheetId };
    return { ...state };
  }
  const need = () => { if (!state) throw new MetricsError('not set up yet: call setup() after signing in', { code: 'not_ready' }); return state; };

  /** Where Drive says the upload has reached: the next byte to send, or the finished file. */
  async function probe(uri, size, signal) {
    const res = await f(uri, { method: 'PUT', headers: { 'Content-Range': `bytes */${size}` }, signal });
    if (res.status === 200 || res.status === 201) return { done: await res.json() };
    if (res.status === 308) { const r = res.headers.get('Range'); return { next: r ? Number(r.split('-')[1]) + 1 : 0 }; }
    await ok(res, 'ask how much of the upload arrived');
    return { next: 0 };
  }

  /**
   * upload(file, { rowId, onProgress, signal }) -> Drive file. Resumable, in CHUNK pieces; after a network error or a
   * 5xx it asks Drive how much arrived and carries on, up to MAX_TRIES in a row, with back-off.
   */
  // Cancelling just stops sending: an unfinished resumable upload never becomes a file in Drive. (A DELETE on the
  // upload address is refused by the browser, CORS, as the real-client check showed on 14 Dec 2026.)
  async function upload(file, { rowId, onProgress = () => {}, signal } = {}) {
    const { folderId } = need();
    const size = file.size, type = file.type || 'application/octet-stream';
    const name = clean(file.name || 'file', 200) || 'file';
    const start = await ok(await f(`${UPLOAD}?uploadType=resumable&fields=${FILE_FIELDS}`, {
      method: 'POST', signal,
      headers: { ...json, 'X-Upload-Content-Type': type, 'X-Upload-Content-Length': String(size) },
      body: JSON.stringify({ name, parents: [folderId], appProperties: { hm: 'file', ...(rowId ? { hmRow: rowId } : {}) } }),
    }), 'start the upload');
    const uri = start.headers.get('Location');
    if (!uri || new URL(uri).origin !== 'https://www.googleapis.com') throw new MetricsError('Drive did not give an upload address', { code: 'upload' });
    let next = 0, tries = 0;
    onProgress(0, size);
    for (;;) {
      if (signal?.aborted) { throw new MetricsError('Upload cancelled.', { code: 'cancelled' }); }
      const end = Math.min(next + CHUNK, size);
      try {
        const res = await f(uri, { method: 'PUT', signal, headers: { 'Content-Range': size === 0 ? 'bytes */0' : `bytes ${next}-${end - 1}/${size}` }, body: size === 0 ? undefined : file.slice(next, end) });
        if (res.status === 200 || res.status === 201) { onProgress(size, size); return res.json(); }
        if (res.status === 308) {
          const r = res.headers.get('Range');
          next = r ? Number(r.split('-')[1]) + 1 : end;
          tries = 0; onProgress(next, size);
          continue;
        }
        if (res.status === 404 || res.status === 410) throw new MetricsError('The upload address expired. Add the file again.', { code: 'google', status: res.status });
        if (res.status < 500 && res.status !== 429) await ok(res, 'upload');
        throw new MetricsError(`Drive answered ${res.status}`, { code: 'retry', status: res.status });
      } catch (e) {
        if (signal?.aborted || e?.name === 'AbortError') { throw new MetricsError('Upload cancelled.', { code: 'cancelled' }); }
        if (e instanceof MetricsError && e.code === 'google') throw e;
        if (++tries >= MAX_TRIES) throw new MetricsError(`The upload stopped after ${MAX_TRIES} tries. Check your connection and add the file again.`, { code: 'upload' });
        await sleep(Math.min(16000, 500 * 2 ** tries));
        const p = await probe(uri, size, signal).catch(() => null);
        if (p?.done) { onProgress(size, size); return p.done; }
        if (p) { next = p.next; onProgress(next, size); }
      }
    }
  }

  /** add(input, { file, existingFile, onProgress, signal }) -> the row written. A file is uploaded before its row. */
  async function add(input, { file = null, existingFile = null, onProgress, signal } = {}) {
    const { sheetId } = need();
    const d = details(input);
    const rowId = globalThis.crypto.randomUUID();
    let meta = existingFile;
    if (file) meta = await upload(file, { rowId, onProgress, signal });
    const row = {
      ...d, file_id: meta?.id ?? '', file_name: meta ? clean(meta.name, 200) : '', mime_type: meta ? clean(meta.mimeType, 200) : '',
      size_bytes: meta?.size != null ? String(meta.size) : '', added_at: now().toISOString(),
    };
    await sheets.append(sheetId, [row]);
    return row;
  }

  /** addMany(inputs, { chunk }) -> rows written: details only (no files), each checked as add() checks it, all before
   *  any is written; appended to the sheet in chunks of at most `chunk` rows (default and most 500), in order.
   *  If Google refuses a chunk, the MetricsError says how many rows went in (err.written) and how many did not. */
  async function addMany(inputs = [], { chunk = 500 } = {}) {
    const { sheetId } = need();
    if (!Array.isArray(inputs)) throw new MetricsError('Nothing to add.', { code: 'rows' });
    if (inputs.length > MAX_ROWS) throw new MetricsError(`At most ${MAX_ROWS.toLocaleString('en-GB')} rows can be added at a time.`, { code: 'rows' });
    const at = now().toISOString();
    const rows = inputs.map((input) => ({ ...details(input), file_id: '', file_name: '', mime_type: '', size_bytes: '', added_at: at }));
    const n = Number(chunk);
    const size = Number.isFinite(n) && n >= 1 ? Math.min(500, Math.floor(n)) : 500;
    let written = 0;
    for (let i = 0; i < rows.length; i += size) {
      const part = rows.slice(i, i + size);
      try { await sheets.append(sheetId, part); } catch (e) {
        const err = new MetricsError(`${written.toLocaleString('en-GB')} of ${rows.length.toLocaleString('en-GB')} rows were added before Google refused the rest (${e?.message || 'no reason given'}). Importing the same file again adds only the rows that are missing.`, { code: 'partial', status: e?.status });
        err.written = written;
        throw err;
      }
      written += part.length;
    }
    return rows;
  }

  async function files() {
    const { folderId, sheetId } = need();
    const out = [];
    let page = '';
    do {
      const u = new URL(DRIVE);
      u.searchParams.set('q', `'${checkId(folderId, 'folder')}' in parents and trashed = false`);
      u.searchParams.set('fields', `nextPageToken,files(${FILE_FIELDS})`);
      u.searchParams.set('pageSize', '1000');
      u.searchParams.set('orderBy', 'createdTime desc');
      if (page) u.searchParams.set('pageToken', page);
      const body = await (await ok(await f(u.href), 'list the files')).json();
      out.push(...(body.files ?? []));
      page = body.nextPageToken || '';
    } while (page);
    return out.filter((x) => x.id !== sheetId);
  }

  /** list() -> { rows, files }: the sheet's rows (g17 read: { _row?, date, ... }) and the folder's files. */
  async function list() {
    const { sheetId } = need();
    const [rows, fl] = await Promise.all([readRows(sheetId), files()]);
    return { rows, files: fl };
  }
  async function readRows(sheetId) {
    const res = await ok(await f(`${SHEETS}/${encodeURIComponent(sheetId)}/values/data?valueRenderOption=UNFORMATTED_VALUE`), 'read the details');
    const [head = [], ...body] = (await res.json()).values ?? [];
    if (head[0] !== '_row') throw new MetricsError('The details sheet is not one this site made (no _row column).', { code: 'sheet' });
    return body.filter((r) => r[0]).map((r) => Object.fromEntries(head.map((h, i) => [h, String(r[i] ?? '')])));
  }

  // One delete at a time, in this tab (a promise chain) and across this browser's tabs (Web Locks, where there are
  // any): finding a row by its id and deleting it by index must not interleave, or a second delete would remove the
  // row that shifted into the index (cl-1.google.dev gen 4, review of 7551283, M1).
  let queue = Promise.resolve();
  const serial = (fn) => {
    const locks = globalThis.navigator?.locks;
    const run = () => (locks ? locks.request('health-metrics-sheet', fn) : fn());
    const p = queue.then(run, run);
    queue = p.catch(() => {});
    return p;
  };
  const columnA = async (sheetId) => ((await (await ok(await f(`${SHEETS}/${encodeURIComponent(sheetId)}/values/data!A:A`), 'find the row')).json()).values ?? []).map((r) => r[0] ?? '');

  function deleteRow(rowId) {
    const { sheetId } = need();
    return serial(async () => {
      // The tab's id first, then column A just before the delete, so the window for a change from another device
      // is one request wide (cl-1.security.semgrep, MET-2).
      const meta = await (await ok(await f(`${SHEETS}/${encodeURIComponent(sheetId)}?fields=sheets.properties`), 'read the sheet')).json();
      const tab = meta.sheets?.find((s) => s.properties?.title === 'data')?.properties?.sheetId;
      if (tab === undefined) throw new MetricsError('The details sheet has no "data" tab.', { code: 'sheet' });
      const before = await columnA(sheetId);
      const index = before.indexOf(rowId);
      if (index < 1) return false;
      await ok(await f(`${SHEETS}/${encodeURIComponent(sheetId)}:batchUpdate`, { method: 'POST', headers: json, body: JSON.stringify({ requests: [{ deleteDimension: { range: { sheetId: tab, dimension: 'ROWS', startIndex: index, endIndex: index + 1 } } }] }) }), 'remove the row');
      const after = await columnA(sheetId);
      const expected = before.filter((_, i) => i !== index);
      if (after.length !== expected.length || after.some((v, i) => v !== expected[i])) {
        throw new MetricsError('Your details sheet changed while a row was being removed. Refresh and check the list; if a record you kept is missing, restore it from the sheet\'s version history in Drive.', { code: 'sheet_changed' });
      }
      return true;
    });
  }
  async function trash(fileId) {
    await ok(await f(`${DRIVE}/${encodeURIComponent(checkId(fileId, 'file'))}?fields=id`, { method: 'PATCH', headers: json, body: JSON.stringify({ trashed: true }) }), 'move the file to the trash');
  }

  /** remove({ rowId, fileId }): the file goes to the person's Drive trash (restorable for 30 days), then its row goes. */
  async function remove({ rowId = '', fileId = '' } = {}) {
    if (fileId) await trash(fileId);
    if (rowId) await deleteRow(rowId);
  }

  /** removeAll(): the whole folder (files and sheet) to the Drive trash, and the app data file deleted. */
  async function removeAll() {
    const { folderId } = need();
    await trash(folderId);
    await appData.remove(STATE_FILE);
    state = null;
  }

  return { setup, upload, add, addMany, list, remove, removeAll, state: () => (state ? { ...state } : null) };
}
