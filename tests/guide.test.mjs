// The Field Guide home page (cg-1 PR #2, landed by cl-8.health.metrics with review fixes). The family bar keeps its
// teal band and white links on every site (Site__Health ec035ce, F1 and F2), so no stylesheet of this site's own may
// style it; the site mark's licence record names the file it covers by hash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const site = new URL('../site/', import.meta.url).pathname;
const assets = join(site, 'assets');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
// Every stylesheet this site serves as its own: all of site/ except the family files (copied from Site__Health), the
// frozen API and the vendored template CSS (both copied unchanged).
const walk = (d, p = '') => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n), `${p}${n}/`) : [`${p}${n}`]));
const own = walk(site).filter((f) => f.endsWith('.css') && !/^(family|api|vendor)\//.test(f));

test('no stylesheet of this site styles the family bar, and none adds visible text through content', () => {
  assert.ok(own.includes('assets/guide.css'));
  for (const f of own) {
    const css = strip(readFileSync(join(site, f), 'utf8'));
    assert.ok(!css.includes('.health-sites'), `${f} names .health-sites`);
    assert.ok(!/content:\s*["'][^"']*[^"'\s][^"']*["']/.test(css), `${f} generates text with content`);
  }
});

test('a focus rule in guide.css never reaches the family bar or the skip link (FR-1)', () => {
  const css = strip(readFileSync(join(assets, 'guide.css'), 'utf8'));
  for (const rule of css.match(/[^{}]+\{[^}]*\}/g) || []) {
    const sel = rule.slice(0, rule.indexOf('{'));
    for (const one of sel.split(',')) if (one.includes(':focus-visible')) {
      assert.match(one, /:is\(header\.guide-head,main,\.family-credit\)\s+:focus-visible|header\.guide-head|main|\.family-credit|\.study|\.guide-notes/, `unscoped focus rule: ${one.trim()}`);
    }
  }
});

test('brand.svg matches its licence record, and every hash in the record is a file that is here', () => {
  const rec = JSON.parse(readFileSync(join(assets, 'brand.LICENCES.json'), 'utf8'));
  const sha = createHash('sha256').update(readFileSync(join(assets, rec.asset))).digest('hex');
  assert.equal(sha, rec.sha256);
  assert.equal(rec.related, undefined);
  assert.ok(rec.licence && rec.terms && rec.source);
});

test('the home page has one appearance switch, Field notes, and no clinic or sharing link', () => {
  const html = readFileSync(join(site, 'index.html'), 'utf8');
  assert.equal((html.match(/class="switcher"/g) || []).length, 1);
  assert.match(html, /<small>Field notes<\/small>/);
  assert.ok(!/clinic/i.test(html));
  assert.match(html, /<link rel="stylesheet" href="\/assets\/guide.css">/);
});
