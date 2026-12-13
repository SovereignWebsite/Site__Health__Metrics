// records.mjs: the list and the timeline, from the details sheet's rows and the folder's files. Pure: no requests.
//
//   join(rows, files) -> { records, unlisted }
//     records   one per row, newest day first, with its file when the file is still in the folder
//               (fileMissing when the row names a file that is gone, such as one moved to the trash in Drive)
//     unlisted  files in the folder with no row ("no details yet"), newest first
//   filter(records, { type, from, to, text })
//   byMonth(records) -> [{ month: 'YYYY-MM', label, records }]

export function join(rows = [], files = []) {
  const byId = new Map(files.map((f) => [f.id, f]));
  const named = new Set();
  const records = rows.map((r) => {
    const file = r.file_id ? byId.get(r.file_id) ?? null : null;
    if (r.file_id) named.add(r.file_id);
    return { id: r._row, date: r.date, type: r.type, title: r.title, value: r.value, unit: r.unit, notes: r.notes,
      addedAt: r.added_at, fileId: r.file_id || '', fileName: r.file_name || '', mimeType: r.mime_type || '',
      size: r.size_bytes === '' || r.size_bytes == null ? null : Number(r.size_bytes),
      file, fileMissing: Boolean(r.file_id) && !file };
  });
  // A file whose upload finished but whose row was never written still names its row in appProperties.hmRow; it is
  // "unlisted" unless a row lists it.
  const unlisted = files.filter((f) => !named.has(f.id)).sort((a, b) => String(b.createdTime).localeCompare(String(a.createdTime)));
  return { records: sort(records), unlisted };
}

export function sort(records) {
  return [...records].sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.addedAt).localeCompare(String(a.addedAt)));
}

export function filter(records, { type = '', from = '', to = '', text = '' } = {}) {
  const t = text.trim().toLowerCase();
  return records.filter((r) => (!type || r.type === type)
    && (!from || r.date >= from) && (!to || r.date <= to)
    && (!t || [r.title, r.notes, r.fileName, r.value, r.unit].some((v) => String(v || '').toLowerCase().includes(t))));
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function monthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  return MONTHS[m - 1] ? `${MONTHS[m - 1]} ${y}` : ym;
}

export function byMonth(records) {
  const groups = new Map();
  for (const r of sort(records)) {
    const k = /^\d{4}-\d{2}/.test(r.date) ? r.date.slice(0, 7) : 'unknown';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  return [...groups].map(([month, recs]) => ({ month, label: month === 'unknown' ? 'No date' : monthLabel(month), records: recs }));
}

export function size(bytes) {
  if (bytes == null || !Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} bytes`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
}

// Only https links to Google Drive or Docs become hrefs (cl-1.google.dev gen 4, review of 7551283, N1).
export function driveLink(url) {
  try { const u = new URL(url); return u.protocol === 'https:' && ['drive.google.com', 'docs.google.com'].includes(u.hostname) ? u.href : null; } catch { return null; }
}

// The type a file opened in the demo is shown with (cl-1.security.semgrep, MET-1): only types a browser shows
// without running anything on this origin; HTML, SVG, XML and the rest are offered as a download instead.
export function safeOpenType(type) {
  const t = String(type || '').toLowerCase().split(';')[0].trim();
  if (t === 'image/svg+xml') return 'application/octet-stream';
  if (/^(image|video|audio)\/[a-z0-9.+-]+$/.test(t) || t === 'application/pdf' || t === 'text/plain') return t;
  return 'application/octet-stream';
}
