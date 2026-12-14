// The measurements chart on the records page: one measure at a time, over time. Pure: no requests, no DOM.
//
// Points come from the template's timeline() (API v0.4, entry-log.mjs), fed this site's Measurement records as
// 'measure' entries; timeline() places each at the day it was measured and orders them. This site has no checks or
// ratings, so nothing is folded. The drawing (records-page.mjs) only turns the layout below into SVG elements.
//
//   measureSeries(records)            -> { series: Map(measure id -> [{ at, day, value }]) oldest first, catalogue
//                                      measures only; skipped: Map(measure id -> count outside the measure's range) }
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
  const series = new Map(), skipped = new Map();
  for (const p of timeline(entries, [])) {
    for (const m of p.measures) {
      const def = measureById(m.measure);
      if (!def || typeof m.value !== 'number' || !Number.isFinite(m.value)) continue;
      // Outside the catalogue's range (a typo such as 999999 steps): left out of the chart and counted (review HM9).
      if (m.value < def.min || m.value > def.max) { skipped.set(m.measure, (skipped.get(m.measure) ?? 0) + 1); continue; }
      if (!series.has(m.measure)) series.set(m.measure, []);
      series.get(m.measure).push({ at: p.at, day: dayOf(p.at), value: m.value });
    }
  }
  return { series, skipped };
}

const pad = (n) => String(n).padStart(2, '0');
const dayOf = (iso) => { const t = new Date(iso); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; };
const round = (v) => Math.round(v * 10) / 10;
// Lowest and highest without spreading into Math.min/max, which throws on very long lists (review HM10).
const extent = (xs) => xs.reduce(([lo, hi], v) => [v < lo ? v : lo, v > hi ? v : hi], [Infinity, -Infinity]);
export const MAX_TICKS = 50;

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
  let [t0, t1] = extent(times);
  if (t0 === t1) { t0 -= 43200000; t1 += 43200000; }
  const [min, max] = extent(values);
  let lo = min, hi = max;
  if (lo === hi) { lo -= Math.max(1, Math.abs(lo) * 0.01); hi += Math.max(1, Math.abs(hi) * 0.01); }
  let step = niceStep(hi - lo, 4);
  // A step too small to move a number this large (or not a number at all) would never end a loop (review HM8):
  // then the axis is just its two ends.
  let usable = Number.isFinite(step) && step > 0 && lo + step !== lo && hi - step !== hi;
  if (usable) {
    const a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step;
    if (Number.isFinite(a) && Number.isFinite(b)) { lo = a; hi = b; } else usable = false;
  }
  if (!usable) { lo = Number.isFinite(lo) ? lo : min; hi = Number.isFinite(hi) ? hi : max; step = hi / 2 - lo / 2; }
  // Halves, so the span stays finite even next to the largest number a float holds.
  const span = hi / 2 - lo / 2 || 1;
  const x = (t) => round(margin.left + ((t - t0) / (t1 - t0)) * w);
  const y = (v) => round(margin.top + (1 - (v / 2 - lo / 2) / span) * h);
  const dots = points.map((p, i) => ({ x: x(times[i]), y: y(p.value), day: p.day, value: p.value }));
  const path = dots.map((d, i) => `${i ? 'L' : 'M'}${d.x} ${d.y}`).join(' ');
  // Value ticks by index, never by adding to a running total, and never more than MAX_TICKS.
  const yTicks = [];
  const count = usable ? Math.min(MAX_TICKS, Math.round((hi - lo) / step)) : 1;
  for (let i = 0; i <= count; i++) {
    const v = i === count ? hi : lo + i * step;
    yTicks.push({ y: y(v), label: String(Number(v.toPrecision(12))) });
  }
  // Up to `ticks` day labels, evenly spread, never repeating; the first and last anchored inside the box.
  const xTicks = [];
  const k = Math.min(Math.max(1, Math.floor(ticks)), points.length);
  for (let i = 0; i < k; i++) {
    const t = k === 1 ? (t0 + t1) / 2 : t0 + ((t1 - t0) * i) / (k - 1);
    const label = dayOf(new Date(t).toISOString());
    if (!xTicks.some((tk) => tk.label === label)) xTicks.push({ x: x(t), label, anchor: k === 1 ? 'middle' : i === 0 ? 'start' : i === k - 1 ? 'end' : 'middle' });
  }
  return { path, dots, xTicks, yTicks, min, max, width, height, margin };
}
