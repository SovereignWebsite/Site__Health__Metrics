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
import { planImport, MAX_IMPORT_CHARS, IMPORT_UNITS } from '../api/v0/v0.4/import-csv.mjs';
import { MEASURES, measureById } from '../api/v0/v0.4/measures.mjs';

export { MAX_IMPORT_CHARS, MEASURES, IMPORT_UNITS };
export const IMPORT_NOTE = 'Imported from a CSV file.';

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
    const value = Number(String(r.value ?? '').trim());
    if (String(r.value ?? '').trim() === '' || !Number.isFinite(value)) continue;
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
