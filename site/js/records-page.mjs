// The records page: sign in, add files and records, see them as a list or a timeline, filter, open, delete.
// Everything goes to the person's own Google Drive (drive-files.mjs), or, in the demo (?demo=1), to an in-memory
// twin (fake-google.mjs) filled with fictional records. Text from Drive is only ever set with textContent.
import { createSession, loadGis } from '../api/v0/v0.4/g17/v0.10.0/index.mjs';
import { createMetricsDrive, TYPES, MetricsError, MAX_ROWS } from './drive-files.mjs';
import { createFakeGoogle } from './fake-google.mjs';
import { join, filter, byMonth, size, sort, driveLink, safeOpenType } from './records.mjs';
import { config } from './config.js';
import { runUploadCheck } from './q1-check.mjs';
import { measureSeries, layout as chartLayout, measureById } from './measure-chart.mjs';
import { plan as planCsv, rowsFor, tooBig, TOO_BIG, MEASURES, IMPORT_UNITS } from './measure-import.mjs';

const $ = (id) => document.getElementById(id);
const demo = new URLSearchParams(location.search).get('demo') === '1';
const q1 = !demo && new URLSearchParams(location.search).get('q1') === '1';
const BIG = 2 * 1024 ** 3;
let g = null, session = null, drive = null, data = { records: [], unlisted: [] }, view = 'list', busy = false, pending = null;

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'text') e.textContent = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k);
  return e;
}
function status(msg, kind = '') {
  const s = $('status');
  s.className = kind;
  s.textContent = msg;
}
const today = () => new Date().toISOString().slice(0, 10);
const explain = (e) => (e instanceof MetricsError || e?.name === 'GoogleApiError' ? e.message : 'Something went wrong. Try again.');

function makeSession() {
  if (demo) {
    g = createFakeGoogle();
    return createSession({ clientId: 'demo', account: 'verified', env: { gis: g.gis, fetch: g.fetch } });
  }
  // Stay signed in across a reload and a browser restart, in this browser (Dinis, 14 Dec 2026 ~00:35Z: "keep sign-in
  // across reloads on all sites"; ~01:43Z: "Keep it in local storage, I think"; decisions.md 2b3cdbf): G17 v0.10.0
  // persist 'device' keeps the token sealed in this browser's local storage for up to the token's hour. Sign out clears it.
  return createSession({ clientId: config.clientId, account: 'verified', ...(config.staySignedIn ? { persist: 'device' } : {}) });
}

// Safari counts a tap only until the first await, so grant() (which asks Google for the token at once) is the first
// thing awaited here; GIS loads at page load (script tag in the page). If the pop-up is still blocked or closes at once,
// a "Continue with Google" button retries from its own tap (Site__Template__Health-Check 28861a2; AgileCell__Platform__Google
// docs/briefs/2026-12-13-safari-sign-in.md). G17 (v0.8.0 on) gives err.reason, so the page branches on it, not on text.
const popupProblem = (e) => e?.reason === 'popup_blocked' || e?.reason === 'popup_closed';
async function signIn() {
  if (busy) return;
  busy = true;
  $('retry').hidden = true;
  status('Signing in…');
  try {
    session ??= makeSession();
    await session.grant(['appdata', 'file']);
    if ($('app').hidden) await enter(); // shares an entry already under way (resume) instead of starting another
  } catch (e) {
    if (popupProblem(e)) {
      status('Sign-in did not finish. Choose Continue with Google to try again.', 'error');
      $('retry').hidden = false; $('retry').focus();
    } else if (e?.reason === 'cancelled') {
      status('Sign-in was cancelled. Your records are only shown after you sign in.');
    } else if (e?.reason === 'gis_missing') {
      status('Google\'s sign-in did not load. Check your connection, then try again.', 'error');
      loadGis().catch(() => {});
    } else status(explain(e), 'error');
  } finally { busy = false; }
}

// After a token (a tap's grant, or resume() after a reload): find or make the folder and sheet, show the records.
// One in-flight entry only: a resume and a tap that both get a token run setup() once (review SSI-1).
let entering = null;
function enter() {
  entering ??= doEnter().finally(() => { entering = null; });
  return entering;
}
async function doEnter() {
  drive = createMetricsDrive(session);
  status('Finding your Health metrics folder in Drive…');
  await drive.setup();
  if (demo && !data.records.length) await seedDemo();
  $('signin').hidden = true; $('app').hidden = false;
  $('who-email').textContent = session.email();
  await refresh();
  status('');
}

// At page load, when sign-in is open: take back this browser's kept sign-in, if there is one (no pop-up, no tap).
// It never sets busy, so a tap on Sign in meanwhile still asks Google at once (Safari); whichever finishes first shows
// the records, and the other does not show them again.
async function resumeKept() {
  if (!config.staySignedIn) return;
  try {
    session ??= makeSession();
    const back = await session.resume();
    if (back && session.has('appdata') && session.has('file') && $('app').hidden) await enter();
  } catch (e) {
    if (!busy) status(explain(e), 'error');
  }
}

// The upload check (Q1): grant() is the first thing awaited, as in signIn().
async function q1Run() {
  if (busy) return;
  busy = true;
  $('q1-run').disabled = true;
  const out = $('q1-report');
  out.textContent = '';
  const report = (t) => { out.textContent += `${t}\n`; };
  // Its own session, never kept in the tab, and signed out at the end (review SSI-2).
  const q1Session = createSession({ clientId: config.clientId, account: 'verified' });
  try {
    await q1Session.grant(['appdata', 'file']);
    await runUploadCheck(q1Session, report);
  } catch (e) {
    report(`Sign-in did not finish: ${e?.message || e}`);
  } finally {
    if (q1Session.isSignedIn()) { await q1Session.signOut().catch(() => {}); report('Signed out; nothing kept in this tab.'); }
    busy = false; $('q1-run').disabled = false;
  }
}

async function signOut() {
  await session?.signOut();
  session = null; drive = null; data = { records: [], unlisted: [] };
  if (demo) { location.replace('./?demo=1'); return; }
  $('app').hidden = true; $('signin').hidden = false;
  status('Signed out. Your files stay in your Drive.');
}

async function refresh() {
  const { rows, files } = await drive.list();
  data = join(rows, files);
  render();
}

function filters() {
  return { type: $('f-type').value, from: $('f-from').value, to: $('f-to').value, text: $('f-text').value };
}

function typeIcon(t) {
  return { 'blood test': 'Lab', scan: 'Scan', video: 'Vid', image: 'Img', 'symptom note': 'Note', measurement: 'Num' }[t] ?? 'File';
}

function openButton(r) {
  if (!r.file) return null;
  if (demo) {
    return el('button', { type: 'button', class: 'secondary', text: 'Open', onclick: () => {
      const f = g.files.get(r.file.id);
      const url = URL.createObjectURL(new Blob([f.data], { type: safeOpenType(f.mimeType) }));
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } });
  }
  const href = driveLink(r.file.webViewLink);
  return href ? el('a', { class: 'button secondary', href, target: '_blank', rel: 'noopener noreferrer', text: 'Open in Drive' }) : null;
}
function downloadLink(r) {
  const href = demo ? null : driveLink(r.file?.webContentLink);
  return href ? el('a', { class: 'button quiet', href, target: '_blank', rel: 'noopener noreferrer', text: 'Download' }) : null;
}

function recordItem(r) {
  const meta = [r.date, r.type, r.fileName && `${r.fileName}${r.size != null ? `, ${size(r.size)}` : ''}`].filter(Boolean).join(' · ');
  return el('li', { class: 'record' },
    el('span', { class: 'icon', 'aria-hidden': 'true', text: typeIcon(r.type) }),
    el('div', {},
      el('h3', { text: r.title }),
      el('p', { class: 'meta', text: meta }),
      r.value ? el('p', { class: 'meta' }, el('span', { class: 'value', text: `${r.value}${r.unit ? ` ${r.unit}` : ''}` })) : null,
      r.notes ? el('p', { class: 'notes', text: r.notes }) : null,
      r.fileMissing ? el('p', { class: 'missing', text: 'The file is no longer in your Health metrics folder (it may be in your Drive trash).' }) : null),
    el('div', { class: 'acts' }, openButton(r), downloadLink(r),
      el('button', { type: 'button', class: 'danger', text: 'Delete', 'aria-label': `Delete ${r.title}`, onclick: () => remove(r) })));
}

function render() {
  const shown = filter(data.records, filters());
  $('count').textContent = `${shown.length} of ${data.records.length} ${data.records.length === 1 ? 'record' : 'records'}`;
  const out = $('records');
  out.replaceChildren();
  out.className = view === 'timeline' ? 'timeline' : '';
  if (!shown.length) out.append(el('p', { class: 'empty', text: data.records.length ? 'Nothing matches these filters.' : 'Nothing here yet. Add your first file or record above.' }));
  else if (view === 'timeline') for (const m of byMonth(shown)) out.append(el('h3', { class: 'month', text: m.label }), el('ul', { class: 'records' }, m.records.map(recordItem)));
  else out.append(el('ul', { class: 'records' }, sort(shown).map(recordItem)));
  for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', String(b.dataset.view === view));
  drawChart();
  const un = $('unlisted');
  un.hidden = !data.unlisted.length;
  $('unlisted-list').replaceChildren(...data.unlisted.map((f) => el('li', { class: 'record' },
    el('span', { class: 'icon', 'aria-hidden': 'true', text: 'File' }),
    el('div', {}, el('h3', { text: f.name }), el('p', { class: 'meta', text: [f.createdTime?.slice(0, 10), f.size != null && size(Number(f.size))].filter(Boolean).join(' · ') })),
    el('div', { class: 'acts' }, el('button', { type: 'button', class: 'secondary', text: 'Add details', onclick: () => giveDetails(f) })))));
}

// The measurements chart (measure-chart.mjs: the template's timeline() over this site's Measurement records).
const SVG = 'http://www.w3.org/2000/svg';
function svg(tag, attrs = {}, text) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text != null) e.textContent = text;
  return e;
}
function drawChart() {
  const { from, to } = filters();
  const { series, skipped } = measureSeries(filter(data.records, { from, to }));
  const card = $('chart'), pick = $('c-measure');
  card.hidden = !series.size;
  if (!series.size) return;
  const ids = [...series.keys()];
  const chosen = ids.includes(pick.value) ? pick.value : ids[0];
  pick.replaceChildren(...ids.map((id) => el('option', { value: id, text: `${measureById(id).label} (${measureById(id).unit})` })));
  pick.value = chosen;
  const m = measureById(chosen), points = series.get(chosen);
  // Laid out at the element's own width, so a phone keeps readable labels (fewer dates when narrow).
  const width = Math.max(280, Math.round($('c-svg').getBoundingClientRect().width || 640));
  const L = chartLayout(points, { width, height: 240, ticks: width < 480 ? 3 : 5 });
  $('c-svg').setAttribute('viewBox', `0 0 ${L.width} ${L.height}`);
  const g = [];
  for (const t of L.yTicks) g.push(svg('line', { class: 'grid-line', x1: L.margin.left, x2: L.width - L.margin.right, y1: t.y, y2: t.y }), svg('text', { class: 'tick', x: L.margin.left - 8, y: t.y + 4, 'text-anchor': 'end' }, t.label));
  for (const t of L.xTicks) g.push(svg('text', { class: 'tick', x: t.x, y: L.height - 8, 'text-anchor': t.anchor }, t.label));
  g.push(svg('line', { class: 'axis', x1: L.margin.left, x2: L.width - L.margin.right, y1: L.height - L.margin.bottom, y2: L.height - L.margin.bottom }));
  if (L.dots.length > 1) g.push(svg('path', { class: 'series', d: L.path }));
  for (const d of L.dots) {
    const dot = svg('circle', { class: 'dot', cx: d.x, cy: d.y, r: 3.5 });
    dot.append(svg('title', {}, `${d.day}: ${d.value} ${m.unit}`));
    g.push(dot);
  }
  $('c-svg').replaceChildren(...g);
  const first = points[0], last = points[points.length - 1];
  const out = skipped.get(chosen) ?? 0;
  $('c-caption').textContent = `${m.label}: ${points.length} ${points.length === 1 ? 'reading' : 'readings'}`
    + (points.length > 1 ? ` from ${first.day} to ${last.day}, between ${L.min} and ${L.max} ${m.unit}; latest ${last.value} ${m.unit}.` : ` on ${first.day}: ${first.value} ${m.unit}.`)
    + (out ? ` ${out} outside ${m.min} to ${m.max} ${m.unit} ${out === 1 ? 'is' : 'are'} left out of the chart; check ${out === 1 ? 'it' : 'them'} in your records.` : '');
  $('c-unit').textContent = `${m.label} (${m.unit})`;
  $('c-rows').replaceChildren(...[...points].reverse().map((p) => el('tr', {}, el('td', { text: p.day }), el('td', { text: String(p.value) }))));
}

function giveDetails(f) {
  pending = f;
  $('a-file').value = ''; $('a-file').disabled = true;
  $('a-existing').hidden = false;
  $('a-existing-name').textContent = f.name;
  $('a-title').value ||= f.name;
  $('add').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('a-title').focus();
}
function clearExisting() {
  pending = null; $('a-file').disabled = false; $('a-existing').hidden = true;
}

async function add(ev) {
  ev.preventDefault();
  if (busy) return;
  const file = $('a-file').files?.[0] ?? null;
  const input = { date: $('a-date').value, type: $('a-type').value, title: $('a-title').value, value: $('a-value').value, unit: $('a-unit').value, notes: $('a-notes').value };
  const ctrl = new AbortController();
  busy = true; $('a-save').disabled = true;
  const prog = $('a-progress');
  if (file) {
    prog.hidden = false; $('a-bar').value = 0; $('a-bar').max = Math.max(1, file.size);
    $('a-cancel').onclick = () => ctrl.abort();
  }
  status(file ? `Uploading ${file.name} to your Drive…${file.size > BIG ? ' Keep this tab open until it finishes.' : ''}` : 'Saving…');
  try {
    await drive.add(input, { file, existingFile: pending, signal: ctrl.signal, onProgress: (n, t) => {
      $('a-bar').value = n; $('a-pct').textContent = `${t ? Math.floor((n / t) * 100) : 100}%`;
    } });
    $('add-form').reset(); $('a-date').value = today(); clearExisting();
    await refresh();
    status('Saved to your Drive.', 'ok');
  } catch (e) {
    status(explain(e), 'error');
    if (e?.code && ['date', 'type', 'title'].includes(e.code)) $(`a-${e.code}`).focus();
  } finally {
    busy = false; $('a-save').disabled = false; prog.hidden = true;
  }
}

async function remove(r) {
  const what = r.file ? `Move "${r.title}" to your Drive trash and remove its details? You can restore the file from your Drive trash for 30 days.` : `Remove "${r.title}"?`;
  if (busy) { status('Wait until the current upload or delete finishes, then try again.'); return; }
  if (!window.confirm(what)) return;
  busy = true;
  for (const b of document.querySelectorAll('.record .danger')) b.disabled = true;
  status('Deleting…');
  try {
    await drive.remove({ rowId: r.id, fileId: r.file ? r.file.id : '' });
    await refresh();
    status(r.file ? 'Moved to your Drive trash, and its details removed.' : 'Removed.', 'ok');
  } catch (e) {
    status(explain(e), 'error');
    await refresh().catch(() => {});
  } finally {
    busy = false;
    for (const b of document.querySelectorAll('.record .danger')) b.disabled = false;
  }
}

// Import measurements from a CSV file (measure-import.mjs, the template's planImport): read here, never uploaded.
let csv = null; // { text, name, mapping, dateFormat, plan }
const SKIPPED_SHOWN = 20;
function measureChoices(c) {
  const opts = [el('option', { value: '', text: 'Leave out' })];
  for (const m of MEASURES) for (const [u] of IMPORT_UNITS[m.id]) opts.push(el('option', { value: `${m.id}:${u}`, text: `${m.label} (${u})` }));
  const sel = el('select', { id: `i-col-${c.index}` }, opts);
  sel.value = c.measure ? `${c.measure}:${c.unit}` : '';
  sel.addEventListener('change', () => { csv.mapping[c.index] = sel.value; replan(); });
  return el('div', { class: 'field' }, el('label', { for: `i-col-${c.index}`, text: `Column "${c.header || `#${c.index + 1}`}"` }), sel);
}
function replan() {
  $('i-run').disabled = true;
  let p;
  try { p = planCsv(csv.text, data.records, { mapping: csv.mapping, dateFormat: csv.dateFormat }); } catch (e) { $('i-summary').textContent = e?.message || 'The file could not be read.'; return; }
  csv.plan = p;
  $('i-datefmt-field').hidden = !(p.ambiguous || csv.dateFormat);
  $('i-columns').replaceChildren(...p.columns.map(measureChoices));
  const parts = [];
  if (p.error) parts.push(p.error);
  else {
    parts.push(`${p.entries.length} ${p.entries.length === 1 ? 'value' : 'values'} to import from ${p.rows} ${p.rows === 1 ? 'row' : 'rows'}.`);
    if (p.duplicates) parts.push(`${p.duplicates} already in your records, left out.`);
    if (p.rounded) parts.push(`${p.rounded} rounded to the measure's step.`);
  }
  if (p.capped) parts.push('Only the first 5,000 rows were read.');
  if (p.skipped.length) parts.push(`${p.skipped.length} skipped${p.skipped.length > SKIPPED_SHOWN ? ` (the first ${SKIPPED_SHOWN} below)` : ''}:`);
  $('i-summary').textContent = parts.join(' ');
  $('i-skipped').replaceChildren(...p.skipped.slice(0, SKIPPED_SHOWN).map((x) => el('li', { text: `Line ${x.line}${x.column ? `, ${x.column}` : ''}: ${x.reason}` })));
  const tooMany = p.entries.length > MAX_ROWS;
  if (tooMany) $('i-summary').textContent += ` That is more than the ${MAX_ROWS.toLocaleString('en-GB')} values one import can add: split the file.`;
  $('i-run').disabled = Boolean(p.error) || !p.entries.length || tooMany;
}
function readCsv() {
  const f = $('i-file').files?.[0];
  csv = null; $('i-run').disabled = true; $('i-columns').replaceChildren(); $('i-skipped').replaceChildren(); $('i-summary').textContent = '';
  $('i-datefmt').value = ''; $('i-datefmt-field').hidden = true;
  if (!f) return;
  if (tooBig(f.size)) { $('i-summary').textContent = TOO_BIG; return; }
  const r = new FileReader();
  r.onerror = () => { $('i-summary').textContent = 'The file could not be read.'; };
  r.onload = () => { csv = { text: String(r.result), name: f.name, mapping: {}, dateFormat: null, plan: null }; replan(); };
  r.readAsText(f);
}
async function runImport() {
  if (busy || !csv?.plan || csv.plan.error || !csv.plan.entries.length) return;
  const rows = rowsFor(csv.plan.entries);
  busy = true; $('i-run').disabled = true;
  status(`Adding ${rows.length} ${rows.length === 1 ? 'measurement' : 'measurements'} to your details sheet…`);
  try {
    await drive.addMany(rows);
    $('i-file').value = ''; readCsv();
    await refresh();
    status(`Imported ${rows.length} ${rows.length === 1 ? 'measurement' : 'measurements'} into your Drive.`, 'ok');
  } catch (e) {
    status(explain(e), 'error'); // a partial write says how many rows went in (drive-files addMany)
    await refresh().catch(() => {});
    if (csv) replan();
  } finally {
    busy = false;
  }
}

async function seedDemo() {
  const txt = (name, body, type) => new File([body], name, { type });
  const samples = [
    [{ date: '2026-10-14', type: 'blood test', title: 'Example blood test', notes: 'Fictional example: a lab report would go here.' }, txt('example-blood-test.txt', 'Fictional example blood test. Not real data.\n', 'text/plain')],
    [{ date: '2026-11-03', type: 'video', title: 'Example knee video', notes: 'Fictional: walking up the stairs.' }, txt('example-knee-video.txt', 'A fictional stand-in for a video file.\n', 'text/plain')],
    [{ date: '2026-11-20', type: 'measurement', title: 'Weight', value: '72', unit: 'kg' }, null],
    [{ date: '2026-12-02', type: 'symptom note', title: 'Example symptom note', notes: 'Fictional: knee stiff in the morning, easier after a walk.' }, null],
  ];
  for (const [d, f] of samples) await drive.add(d, { file: f });
}

function init() {
  const types = TYPES.map((t) => el('option', { value: t, text: t[0].toUpperCase() + t.slice(1) }));
  $('a-type').replaceChildren(...types.map((o) => o.cloneNode(true)));
  $('f-type').replaceChildren(el('option', { value: '', text: 'All types' }), ...types);
  $('a-date').value = today();
  $('a-file').addEventListener('change', () => {
    const f = $('a-file').files?.[0];
    $('a-big').hidden = !(f && f.size > BIG);
    if (f && !$('a-title').value) $('a-title').value = f.name.replace(/\.[^.]+$/, '');
    if (f && f.type.startsWith('video/')) $('a-type').value = 'video';
    else if (f && f.type.startsWith('image/')) $('a-type').value = 'image';
  });
  $('a-existing-clear').addEventListener('click', clearExisting);
  $('add-form').addEventListener('submit', add);
  $('i-file').addEventListener('change', readCsv);
  $('i-datefmt').addEventListener('change', () => { if (!csv) return; csv.dateFormat = $('i-datefmt').value || null; replan(); });
  $('i-run').addEventListener('click', runImport);
  $('c-measure').addEventListener('change', drawChart);
  let resized = 0;
  window.addEventListener('resize', () => { clearTimeout(resized); resized = setTimeout(() => { if (!$('chart').hidden) drawChart(); }, 150); });
  for (const id of ['f-type', 'f-from', 'f-to', 'f-text']) $(id).addEventListener('input', render);
  $('f-clear').addEventListener('click', () => { for (const id of ['f-type', 'f-from', 'f-to', 'f-text']) $(id).value = ''; render(); });
  for (const b of document.querySelectorAll('[data-view]')) b.addEventListener('click', () => { view = b.dataset.view; render(); });
  $('signout').addEventListener('click', signOut);
  $('refresh').addEventListener('click', () => refresh().then(() => status('Up to date.', 'ok'), (e) => status(explain(e), 'error')));
  document.documentElement.dataset.mode = demo ? 'demo' : 'google';
  for (const e of document.querySelectorAll('[data-demo]')) e.hidden = !demo;
  for (const e of document.querySelectorAll('[data-google]')) e.hidden = demo;
  if (demo) { signIn(); return; }
  if (q1 && config.clientId) {
    $('q1').hidden = false;
    $('q1-run').addEventListener('click', q1Run);
  }
  if (!config.clientId || !config.signInOpen) {
    $('signin-button').disabled = true;
    $('not-on').hidden = false;
    return;
  }
  $('signin-button').addEventListener('click', signIn);
  $('retry').addEventListener('click', signIn);
  resumeFirst();
}

// A person who is still signed in must not be shown the sign-in card while the kept sign-in is checked (a defect seen
// on a sibling site, cl-1.health.mykneescore cf371c5): the card stays hidden until resume() settles, or at most
// RESUME_WAIT_MS, then shows only if the records did not open.
const RESUME_WAIT_MS = 8000;
function resumeFirst() {
  if (!config.staySignedIn) return;
  $('signin').hidden = true;
  status('Checking whether you are still signed in…');
  let shown = false;
  const show = () => {
    if (shown) return;
    shown = true;
    if (!$('app').hidden) return;
    $('signin').hidden = false;
    if ($('status').textContent.startsWith('Checking whether')) status('');
  };
  const wait = setTimeout(show, RESUME_WAIT_MS);
  resumeKept().finally(() => { clearTimeout(wait); show(); });
}
init();
