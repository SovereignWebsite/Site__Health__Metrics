// Import measurements from a CSV file into the details sheet. Pure: no requests, no storage.
//
// The file is read in the browser (FileReader) and never uploaded. The template's planImport (API v0.4,
// import-csv.mjs) reads it: every cell only as text, parsed as a date or a number, nothing evaluated, at most
// 5,000 rows and 2 MB. This module only maps between its entries and this site's rows:
//
//   existingEntries(records)        this site's Measurement records -> the template's entry shape, for de-duplication
//   plan(text, records, options)    planImport with those entries; options as planImport (mapping, dateFormat)
//   rowsFor(plan.entries)           -> details inputs for drive.addMany(): type measurement, title the measure's label,
//                                      value and the measure's own unit, the local day of the reading
//
// Days: a date with no time is that day. A date with a time and a zone (2026-12-01T23:30:00Z) is placed on the day
// it falls in this browser's time zone, as planImport de-duplicates by that day; the card says so (review HM3).
import { planImport, MAX_IMPORT_CHARS, IMPORT_UNITS } from '../api/v0/v0.4/import-csv.mjs';
import { MEASURES, measureById } from '../api/v0/v0.4/measures.mjs';

export { MAX_IMPORT_CHARS, MEASURES, IMPORT_UNITS };
export const IMPORT_NOTE = 'Imported from a CSV file.';
// A file larger than this is refused before it is read: 2 MB of text is at most 8 MB of UTF-8.
export const MAX_FILE_BYTES = MAX_IMPORT_CHARS * 4;
export const tooBig = (bytes) => !(Number(bytes) <= MAX_FILE_BYTES);
export const TOO_BIG = 'The file is too large to import (over 8 MB). An import reads at most 2 MB of text: choose a smaller file, or split it.';

const pad = (n) => String(n).padStart(2, '0');
// The local day of a time, as YYYY-MM-DD: the same day planImport de-duplicates on.
export const localDay = (iso) => { const t = new Date(iso); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; };
// Noon local time on a YYYY-MM-DD day, so its local day is that day in any time zone.
const noonOf = (day) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d, 12).toISOString(); };
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Which catalogue measure a record is: type measurement, its title the measure's label and its unit the measure's. */
export function measureOf(record) {
  if (record?.type !== 'measurement') return null;
  const title = String(record.title ?? '').trim().toLowerCase(), unit = String(record.unit ?? '').trim().toLowerCase();
  return MEASURES.find((m) => m.label.toLowerCase() === title && m.unit.toLowerCase() === unit) ?? null;
}

export function existingEntries(records = []) {
  const out = [];
  for (const r of records) {
    const m = measureOf(r);
    if (!m || !DAY.test(String(r.date))) continue;
    // A value typed with a thousands comma (8,400) counts as 8400; with a decimal comma (72,4) as 72.4 (review HM4).
    const raw = String(r.value ?? '').trim().replace(/^(-?\d{1,3}),(\d{3})$/, '$1$2').replace(/^(-?\d+),(\d+)$/, '$1.$2');
    const value = Number(raw);
    if (raw === '' || !Number.isFinite(value)) continue;
    out.push({ kind: 'measure', target: m.id, value, observedAt: noonOf(r.date) });
  }
  return out;
}

export function plan(text, records = [], options = {}) {
  if (typeof text !== 'string') throw new TypeError('plan: text must be a string');
  return planImport(text, { ...options, existing: existingEntries(records) });
}

export function rowsFor(entries = []) {
  return entries.map((e) => {
    const m = measureById(e.target);
    if (!m || e.kind !== 'measure') throw new TypeError('rowsFor: not a measure entry');
    return { date: localDay(e.observedAt), type: 'measurement', title: m.label, value: String(e.value), unit: m.unit, notes: IMPORT_NOTE };
  });
}
