// The local navigation under the family bar (cg-1 PR #3, brief 2a F4, landed by cl-8.health.metrics). Its links are
// this site's "menu" in site/family/family.json (copied from Site__Health); tools/build_local.py writes them into each
// masthead, and this test fails when a page and family.json disagree. One mark on every page: the inline bar chart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const site = new URL('../site/', import.meta.url).pathname;
const walk = (d, p = '') => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n), `${p}${n}/`) : [`${p}${n}`]));
const pages = walk(site).filter((f) => f.endsWith('.html') && !/^(api|vendor)\//.test(f));
const family = JSON.parse(readFileSync(join(site, 'family/family.json'), 'utf8'));
const menu = family.sites.find((s) => s.id === 'metrics').menu;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

test('family.json gives this site a menu of same-site links, and no clinic link', () => {
  assert.ok(menu.links.length >= 1);
  for (const [, url] of menu.links) assert.match(url, /^\/(?!\/)/);
  assert.equal(menu.clinic, undefined);
});

test('every page with a masthead carries exactly the family.json menu, current page marked', () => {
  let n = 0;
  for (const f of pages) {
    const html = readFileSync(join(site, f), 'utf8');
    const head = html.match(/<header class="(?:top|mast)(?: guide-head)?">[\s\S]*?<\/header>/);
    if (!head || !html.includes('data-health-family')) continue;
    n++;
    const path = '/' + f.replace(/index\.html$/, '');
    const want = '<nav class="own local-links" aria-label="This site">' + menu.links.map(([t, u]) => `<a href="${esc(u)}"${u === path ? ' aria-current="page"' : ''}>${esc(t)}</a>`).join('') + '</nav>';
    assert.ok(head[0].includes(want), `${f}: local menu differs from family.json`);
    assert.equal((head[0].match(/<svg /g) || []).length, 1, `${f}: one inline mark`);
    assert.ok(!/clinic/i.test(head[0]), `${f}: clinic link`);
    assert.match(html, /<link rel="stylesheet" href="\/assets\/local-nav.css">/, f);
  }
  assert.ok(n >= 6, `only ${n} pages with a masthead`);
});

test('local-nav.css draws no second mark and generates no text', () => {
  const css = readFileSync(join(site, 'assets/local-nav.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!css.includes('brand.svg'));
  assert.ok(!/(^|[;{\s])content\s*:/.test(css));
});

test('brand.LICENCES.json names no product or model in its source', () => {
  const rec = JSON.parse(readFileSync(join(site, 'assets/brand.LICENCES.json'), 'utf8'));
  assert.ok(!/chatgpt|gpt|openai|dall|midjourney|claude|gemini|stable diffusion/i.test(rec.source), rec.source);
});
