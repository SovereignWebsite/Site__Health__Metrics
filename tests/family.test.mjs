// The health family (Dinis, 15 Dec 2026 ~21:03Z: "build and connect all these sites together"; My Knee Score left the
// family at ~21:06Z). site/family/ is copied byte for byte from Site__Health 924e835 (site/family/, with the
// DM Sans fonts; earlier 7c73a03, 3b60e77, 67e7ace); every
// page carries the empty bar the module fills; the footer list and the home page's Health family section are written
// by hand from family.json, and this test fails as soon as family.json changes without them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { familyLinks } from '../site/family/health-family.mjs';

const site = new URL('../site/', import.meta.url).pathname;
const sha = (p) => createHash('sha256').update(readFileSync(join(site, p))).digest('hex');
const PIN = {
  'family/family.json': '85464596b2071920eb3ea8962386caaa471eb24322b1c1dd8c5cb764e01871a7',
  'family/health-family.mjs': '282ad6929e2d03b08c6cc59c3ca73f3754983c30538f86d41ccc05c3f06b8fea',
  'family/health-family.css': '74939987f5257e38b41e9545583fa2ba53df7ce7ca0682db7cf6fbea22ba29c6',
  'family/fonts/DMSans_400Regular.woff': '526a747ed43de2b823a6678ca214cb691be0a75b9ed8fc40cd92e8809b881427',
  'family/fonts/DMSans_700Bold.woff': '0d9f38fa8d524dacae577263afa3df290c80deef2ae0b0c211800013881c4a79',
  'family/fonts/OFL.txt': '9af36190332437f5ecd09974de43c1f7c77a310a996cdd8ceb25628b458840e1',
};
const OWN = 'https://metrics.health.sovereignweb.site/';
const family = JSON.parse(readFileSync(join(site, 'family/family.json'), 'utf8'));
const walk = (d, p = '') => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n), `${p}${n}/`) : [`${p}${n}`]));
const pages = walk(site).filter((f) => f.endsWith('.html') && !f.startsWith('api/') && !f.startsWith('vendor/'));
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

test('the family files are Site__Health 924e835 byte for byte, and nothing else is in /family/', () => {
  for (const [p, h] of Object.entries(PIN)) assert.equal(sha(p), h, p);
  assert.deepEqual(walk(join(site, 'family')).map((f) => `family/${f}`).sort(), Object.keys(PIN).sort());
});

test('every page: the family CSS and module once, one empty bar, no old static bar, no My Knee Score', () => {
  assert.ok(pages.length >= 8);
  for (const p of pages) {
    const s = readFileSync(join(site, p), 'utf8');
    assert.equal(s.split('href="/family/health-family.css"').length - 1, 1, p);
    assert.equal(s.split('<script type="module" src="/family/health-family.mjs"></script>').length - 1, 1, p);
    assert.equal(s.split('<nav class="health-sites" aria-label="Health family" data-health-family></nav>').length - 1, 1, p);
    assert.equal((s.match(/class="health-sites"/g) || []).length, 1, p);
    assert.doesNotMatch(s, /mykneescore|My Knee Score/i, p);
  }
});

test('the bar links the live sites only, and marks this site as current', () => {
  const links = familyLinks(family, new URL(OWN).host);
  assert.deepEqual(links.map((l) => l.url), family.sites.filter((s) => s.live === true).map((s) => s.url));
  assert.deepEqual(links.filter((l) => l.current).map((l) => l.url), [OWN]);
});

test('the footer lists every other live site, in family order', () => {
  const want = family.sites.filter((s) => s.live === true && s.url !== OWN).map((s) => `<li><a href="${s.url}">${esc(s.name)}</a></li>`).join('');
  for (const p of pages) {
    const s = readFileSync(join(site, p), 'utf8');
    if (!s.includes('id="foot-health"')) continue;
    assert.match(s, /<h2 id="foot-health">Health sites<\/h2>/, p); // not "Health family": the bar has that name, and landmarks must be unique (axe)
    assert.ok(s.includes(`<ul>${want}</ul>`), p);
  }
});

test('the home page has a Health family section: every site, live ones linked, the others not', () => {
  const s = readFileSync(join(site, 'index.html'), 'utf8');
  const sec = s.slice(s.indexOf('<section class="family-list"'), s.indexOf('</section>', s.indexOf('<section class="family-list"')));
  assert.ok(sec.includes('<h2 id="family-title">Health family</h2>'));
  for (const x of family.sites) {
    assert.ok(sec.includes(`<p>${esc(x.about)}</p>`), x.id);
    const linked = sec.includes(`<a href="${x.url}">`);
    assert.equal(linked, x.live === true && x.url !== OWN, x.id);
  }
});

// Review MET-F1 (cl-1.google.dev gen 7, 15 Dec 2026; as Site__Health c6a78ed): every page has a Content-Security-Policy,
// the seed pages (start, agents, admin, policy) included, and no inline script, style block or style attribute.
test('every page has a CSP and no inline script or style', () => {
  for (const p of pages) {
    const s = readFileSync(join(site, p), 'utf8');
    const csp = (s.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/) || [])[1];
    assert.ok(csp, `${p}: has a Content-Security-Policy`);
    for (const d of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'", "base-uri 'none'", "object-src 'none'"]) assert.ok(csp.includes(d), `${p}: ${d}`);
    assert.doesNotMatch(s, /<style[\s>]/i, `${p}: no <style> block`);
    assert.doesNotMatch(s, /\sstyle="/i, `${p}: no style attribute`);
    for (const [tag] of s.matchAll(/<script\b[^>]*>/gi)) assert.match(tag, /\ssrc="/, `${p}: no inline script`);
  }
});
