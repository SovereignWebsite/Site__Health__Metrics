// The measurements chart on the records page: one measure at a time, over time. Pure: no requests, no DOM.
//
// Points come from the template's timeline() (API v0.4, entry-log.mjs), fed this site's Measurement records as
// 'measure' entries; timeline() places each at the day it was measured and orders them. This site has no checks or
// ratings, so nothing is folded. The drawing (records-page.mjs) only turns the layout below into SVG elements.
//
//   measureSeries(records)            -> Map(measure id -> [{ at, day, value }]) oldest first, catalogue measures only
//   layout(points, { width, height, ticks }) -> { path, dots, xTicks, yTicks, min, max } in SVG user units
//                                      (drawn at the element's own width, so text keeps its size on a phone)
import { timeline } from '../api/v0/v0.4/entry-log.mjs';
import { MEASURES, measureById } from '../api/v0/v0.4/measures.mjs';
import { measureOf, existingEntries } from './measure-import.mjs';

export { MEASURES, measureById };

export function measureSeries(records = []) {
  const entries = [];
  let n = 0;
  for (const r of records) {
    if (!measureOf(r)) continue;
    for (const e of existingEntries([r])) {
      n += 1;
      entries.push({ ...e, id: `m${n}`, source: 'import', savedAt: e.observedAt, previous: null });
    }
  }
  const out = new Map();
  for (const p of timeline(entries, [])) {
    for (const m of p.measures) {
      if (!measureById(m.measure) || typeof m.value !== 'number' || !Number.isFinite(m.value)) continue;
      if (!out.has(m.measure)) out.set(m.measure, []);
      out.get(m.measure).push({ at: p.at, day: dayOf(p.at), value: m.value });
    }
  }
  return out;
}

const pad = (n) => String(n).padStart(2, '0');
const dayOf = (iso) => { const t = new Date(iso); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; };
const round = (v) => Math.round(v * 10) / 10;

// "Nice" steps for the value axis: 1, 2 or 5 times a power of ten.
function niceStep(span, count) {
  const raw = span / Math.max(1, count);
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((k) => k * p).find((s) => s >= raw) ?? 10 * p;
}

export function layout(points = [], { width = 640, height = 240, ticks = 5, pad: margin = { top: 12, right: 12, bottom: 28, left: 52 } } = {}) {
  const w = width - margin.left - margin.right, h = height - margin.top - margin.bottom;
  if (!points.length) return { path: '', dots: [], xTicks: [], yTicks: [], min: null, max: null };
  const times = points.map((p) => Date.parse(p.at)), values = points.map((p) => p.value);
  let t0 = Math.min(...times), t1 = Math.max(...times);
  if (t0 === t1) { t0 -= 43200000; t1 += 43200000; }
  let lo = Math.min(...values), hi = Math.max(...values);
  if (lo === hi) { lo -= 1; hi += 1; }
  const step = niceStep(hi - lo, 4);
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
  const x = (t) => round(margin.left + ((t - t0) / (t1 - t0)) * w);
  const y = (v) => round(margin.top + (1 - (v - lo) / (hi - lo)) * h);
  const dots = points.map((p, i) => ({ x: x(times[i]), y: y(p.value), day: p.day, value: p.value }));
  const path = dots.map((d, i) => `${i ? 'L' : 'M'}${d.x} ${d.y}`).join(' ');
  const yTicks = [];
  for (let v = lo; v <= hi + step / 2; v += step) yTicks.push({ y: y(v), label: String(Number(v.toFixed(6))) });
  // Up to `ticks` day labels, evenly spread, never repeating; the first and last anchored inside the box.
  const xTicks = [];
  const k = Math.min(Math.max(1, Math.floor(ticks)), points.length);
  for (let i = 0; i < k; i++) {
    const t = k === 1 ? (t0 + t1) / 2 : t0 + ((t1 - t0) * i) / (k - 1);
    const label = dayOf(new Date(t).toISOString());
    if (!xTicks.some((tk) => tk.label === label)) xTicks.push({ x: x(t), label, anchor: k === 1 ? 'middle' : i === 0 ? 'start' : i === k - 1 ? 'end' : 'middle' });
  }
  return { path, dots, xTicks, yTicks, min: Math.min(...values), max: Math.max(...values), width, height, margin };
}
