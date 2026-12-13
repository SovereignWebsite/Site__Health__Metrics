// fake-google.mjs: an in-memory twin of the Google calls this site makes, for the demo and the tests.
// Google Identity Services (token model), userinfo, Drive files (list, get, create, update, resumable upload,
// app data) and Sheets (create, values append and get, batchUpdate deleteDimension). Nothing leaves the page and
// nothing is stored in the browser: reloading clears it. Fictional data only.

const enc = new TextEncoder();
const reply = (status, body, headers = {}) => new Response(body == null ? null : typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
let counter = 0;
const newId = (p) => `${p}${String(++counter).padStart(4, '0')}${Math.random().toString(36).slice(2, 12)}`.padEnd(20, 'x');

export function createFakeGoogle({ email = 'demo.person@example.org', failChunks = 0 } = {}) {
  const files = new Map();   // id -> { id, name, mimeType, parents, appProperties, trashed, createdTime, data: Uint8Array, space }
  const sheets = new Map();  // id -> { tabs: [{ sheetId, title, rows: [[...]] }] }
  const uploads = new Map(); // upload id -> { meta, total, received: [] }
  const log = [];
  let token = 0, drop = failChunks;
  const tokens = new Set();

  function fileOut(f, fields) {
    const all = { id: f.id, name: f.name, mimeType: f.mimeType, size: f.data ? String(f.data.length) : undefined, createdTime: f.createdTime,
      parents: f.parents, appProperties: f.appProperties, trashed: f.trashed,
      webViewLink: `https://drive.google.com/file/d/${f.id}/view`, webContentLink: `https://drive.google.com/uc?id=${f.id}&export=download` };
    if (!fields) return all;
    const want = fields.replace(/^.*files\(/, '').replace(/\).*$/, '').split(',').map((s) => s.trim());
    return Object.fromEntries(want.filter((k) => all[k] !== undefined).map((k) => [k, all[k]]));
  }
  function makeFile(meta, data, space = 'drive') {
    const f = { id: newId('f'), name: meta.name ?? 'untitled', mimeType: meta.mimeType ?? 'application/octet-stream', parents: meta.parents ?? (space === 'drive' ? ['root'] : ['appDataFolder']),
      appProperties: meta.appProperties ?? {}, trashed: false, createdTime: new Date(Date.now() + counter).toISOString(), data, space };
    files.set(f.id, f);
    return f;
  }
  function match(f, q, spaces) {
    if ((spaces === 'appDataFolder') !== (f.space === 'appdata')) return false;
    if (/trashed = false/.test(q) && f.trashed) return false;
    let m;
    if ((m = q.match(/name = '([^']*)'/)) && f.name !== m[1]) return false;
    if ((m = q.match(/'([^']+)' in parents/)) && !f.parents.includes(m[1])) return false;
    if ((m = q.match(/appProperties has \{ key='([^']+)' and value='([^']+)' \}/)) && f.appProperties?.[m[1]] !== m[2]) return false;
    return true;
  }
  const bytes = async (body) => (body == null ? new Uint8Array() : body instanceof Uint8Array ? body : typeof body === 'string' ? enc.encode(body) : new Uint8Array(await new Response(body).arrayBuffer()));

  async function drive(u, init, method) {
    const path = decodeURIComponent(u.pathname);
    if (u.pathname.startsWith('/upload/drive/v3/files')) {
      const type = u.searchParams.get('uploadType');
      const id = path.split('/')[5];
      if (type === 'resumable' && method === 'POST') {
        const uid = newId('u');
        uploads.set(uid, { meta: JSON.parse(init.body), mimeType: init.headers.get('X-Upload-Content-Type'), total: Number(init.headers.get('X-Upload-Content-Length')), received: new Uint8Array(0) });
        return reply(200, '', { Location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${uid}` });
      }
      if (u.searchParams.get('upload_id')) {
        const uid = u.searchParams.get('upload_id'), up = uploads.get(uid);
        if (!up) return reply(404, { error: { message: 'upload not found' } });
        if (method === 'DELETE') { uploads.delete(uid); return reply(499, ''); }
        const range = init.headers.get('Content-Range') || '';
        const done = () => { uploads.delete(uid); const f = makeFile({ ...up.meta, mimeType: up.mimeType }, up.received); return reply(200, fileOut(f)); };
        const partial = () => reply(308, '', up.received.length ? { Range: `bytes=0-${up.received.length - 1}` } : {});
        if (range.startsWith('bytes */')) return up.received.length === up.total ? done() : partial();
        const [, a, b] = range.match(/bytes (\d+)-(\d+)\/\d+/) || [];
        const chunk = await bytes(init.body);
        if (drop > 0) { drop--; throw new TypeError('network error (fake)'); }
        if (Number(a) !== up.received.length || chunk.length !== Number(b) - Number(a) + 1) return reply(400, { error: { message: 'bad range' } });
        const all = new Uint8Array(up.received.length + chunk.length); all.set(up.received); all.set(chunk, up.received.length); up.received = all;
        return up.received.length === up.total ? done() : partial();
      }
      if (type === 'multipart' && method === 'POST') {
        const parts = String(init.body).split(/--sw-[^\r\n]*/).filter((p) => p.includes('\r\n\r\n'));
        const meta = JSON.parse(parts[0].split('\r\n\r\n')[1].trim());
        const content = parts[1].split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, '');
        const f = makeFile(meta, enc.encode(content), meta.parents?.[0] === 'appDataFolder' ? 'appdata' : 'drive');
        return reply(200, { id: f.id, name: f.name });
      }
      if (type === 'media' && method === 'PATCH' && files.has(id)) { files.get(id).data = await bytes(init.body); return reply(200, { id }); }
      return reply(400, { error: { message: `fake: upload not handled ${u.href}` } });
    }
    const id = path.split('/')[4];
    if (!id) {
      if (method === 'GET') {
        const q = u.searchParams.get('q') || '';
        const found = [...files.values()].filter((f) => match(f, q, u.searchParams.get('spaces'))).sort((a, b) => b.createdTime.localeCompare(a.createdTime));
        return reply(200, { files: found.map((f) => fileOut(f, u.searchParams.get('fields'))) });
      }
      if (method === 'POST') { const f = makeFile(JSON.parse(init.body), null); return reply(200, { id: f.id }); }
    }
    const f = files.get(id);
    if (!f) return reply(404, { error: { message: 'File not found' } });
    if (method === 'GET' && u.searchParams.get('alt') === 'media') return reply(200, new TextDecoder().decode(f.data));
    if (method === 'GET') return reply(200, fileOut(f, u.searchParams.get('fields')));
    if (method === 'PATCH') {
      const body = init.body ? JSON.parse(init.body) : {};
      if (body.trashed === true) { f.trashed = true; for (const c of files.values()) if (c.parents.includes(id)) c.trashed = true; }
      if (body.appProperties) f.appProperties = { ...f.appProperties, ...body.appProperties };
      const add = u.searchParams.get('addParents'), rm = u.searchParams.get('removeParents');
      if (rm) f.parents = f.parents.filter((p) => !rm.split(',').includes(p));
      if (add) f.parents.push(add);
      return reply(200, { id });
    }
    if (method === 'DELETE') { files.delete(id); return reply(204, null); }
    return reply(400, { error: { message: 'fake: drive call not handled' } });
  }

  async function sheetsApi(u, init, method) {
    const path = decodeURIComponent(u.pathname).replace('/v4/spreadsheets', '');
    if (path === '' && method === 'POST') {
      const body = JSON.parse(init.body);
      const f = makeFile({ name: body.properties.title, mimeType: 'application/vnd.google-apps.spreadsheet' }, null);
      sheets.set(f.id, { tabs: [{ sheetId: 7, title: body.sheets[0].properties.title, rows: [] }] });
      return reply(200, { spreadsheetId: f.id, spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${f.id}/edit` });
    }
    const [, id, rest = ''] = path.match(/^\/([^/:]+)(.*)$/) || [];
    const s = sheets.get(id);
    if (!s || files.get(id)?.trashed) return reply(404, { error: { message: 'Requested entity was not found.' } });
    const tab = s.tabs[0];
    if (rest === '' && method === 'GET') return reply(200, { sheets: s.tabs.map((t) => ({ properties: { sheetId: t.sheetId, title: t.title } })) });
    if (rest === ':batchUpdate') {
      for (const r of JSON.parse(init.body).requests) {
        const d = r.deleteDimension?.range;
        if (d && d.dimension === 'ROWS' && d.sheetId === tab.sheetId) tab.rows.splice(d.startIndex, d.endIndex - d.startIndex);
      }
      return reply(200, {});
    }
    const m = rest.match(/^\/values\/([^!]+)(?:!(.*))?$/);
    if (m) {
      const [, , range = ''] = m;
      if (range.endsWith(':append') && method === 'POST') { tab.rows.push(...JSON.parse(init.body).values.map((r) => r.map(String))); return reply(200, {}); }
      if (method === 'GET') {
        if (range === '1:1') return reply(200, { values: tab.rows.slice(0, 1) });
        if (range === 'A:A') return reply(200, { values: tab.rows.map((r) => [r[0]]) });
        return reply(200, { values: tab.rows.map((r) => [...r]) });
      }
    }
    return reply(400, { error: { message: `fake: sheets call not handled ${u.href}` } });
  }

  async function fetchFake(url, init = {}) {
    const u = new URL(url);
    const method = (init.method || 'GET').toUpperCase();
    const headers = new Headers(init.headers || {});
    log.push({ method, host: u.hostname, path: u.pathname, auth: headers.get('Authorization') });
    const auth = headers.get('Authorization')?.replace(/^Bearer /, '');
    if (!tokens.has(auth)) return reply(401, { error: { message: 'Invalid Credentials' } });
    const i = { ...init, headers };
    if (u.hostname === 'openidconnect.googleapis.com') return reply(200, { sub: '1000', email, email_verified: true, name: 'Demo person' });
    if (u.hostname === 'www.googleapis.com') return drive(u, i, method);
    if (u.hostname === 'sheets.googleapis.com') return sheetsApi(u, i, method);
    return reply(404, { error: { message: 'fake: unknown host' } });
  }

  const gis = {
    initTokenClient: ({ scope, callback }) => ({
      requestAccessToken: () => setTimeout(() => {
        const t = `fake-token-${++token}`; tokens.add(t);
        callback({ access_token: t, expires_in: 3600, scope });
      }, 0),
    }),
    revoke: (t, done) => { tokens.delete(t); done?.(); },
  };

  return { gis, fetch: fetchFake, files, sheets, log, setDrop: (n) => { drop = n; } };
}
