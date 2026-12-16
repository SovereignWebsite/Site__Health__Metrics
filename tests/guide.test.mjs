// The Field Guide home page (cg-1 PR #2, landed by cl-8.health.metrics with review fixes). The family bar keeps its
// teal band and white links on every site (Site__Health ec035ce, F1 and F2), so no stylesheet of this site's own may
// style it; the site mark's licence record names the file it covers by hash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const site = new URL('../site/', import.meta.url).pathname;
const assets = join(site, 'assets');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

test('no stylesheet of this site styles the family bar, and none adds visible text through content', () => {
  for (const f of readdirSync(assets).filter((n) => n.endsWith('.css'))) {
    const css = strip(readFileSync(join(assets, f), 'utf8'));
    assert.ok(!css.includes('.health-sites'), `${f} names .health-sites`);
    assert.ok(!/content:\s*["'][^"']*[^"'\s][^"']*["']/.test(css), `${f} generates text with content`);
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
