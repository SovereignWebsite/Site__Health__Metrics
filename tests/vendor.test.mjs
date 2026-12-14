// Every file copied from Site__Template__Health-Check matches what the template released:
// - the stylesheets, at the pinned commit (site/vendor/health-check/<pin>/MANIFEST.json, from tools/sync-template.sh);
// - the API, one frozen version copied whole (site/api/vN/vN.M/, from tools/sync-api.sh), against its own manifest.json,
//   whose sha256 is the one the release named. An edit to a copy fails the deploy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { stampAssets } from '../tools/stamp-assets.mjs';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const sha = (data) => createHash('sha256').update(data).digest('hex');
const walk = (d, p = '') => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n), `${p}${n}/`) : [`${p}${n}`]));
const site = new URL('../site/', import.meta.url).pathname;

// The pinned API: Site__Template__Health-Check ceae0f9, reviewed by cl-1.google.dev and attested by
// cl-1.security.semgrep (297da03..231bc9e; freeze checked 46/46 in Site__Platform__Semgrep fee187e).
const API = { line: 'v0', version: 'v0.4', commit: 'ceae0f93e8bf4ac332e86afeff1a0efbe8f8a9ed',
  manifestSha256: 'e02d3959ae219b4c676e4fecd829507feb9b2172ecb0ee06d205b164af40ee7f', g17: 'g17/v0.10.0' };
// What this site may import from it. Agent access (agent-grants.mjs, qr.mjs) and the rest are served, as the folder is
// copied whole, but never imported: no sharing in phase one (Dinis), agent access off until he decides.
const ALLOWED = ['entry-log.mjs', 'g17/v0.10.0/index.mjs', 'import-csv.mjs', 'measures.mjs'];
const apiDir = join(site, 'api', API.line, API.version);

test('API: only the pinned version is here', () => {
  assert.deepEqual(readdirSync(join(site, 'api')), [API.line]);
  assert.deepEqual(readdirSync(join(site, 'api', API.line)), [API.version]);
});

test('API: manifest.json is the released one, frozen', () => {
  const raw = readFileSync(join(apiDir, 'manifest.json'));
  assert.equal(sha(raw), API.manifestSha256);
  const m = JSON.parse(raw);
  assert.equal(m.immutable, true);
  assert.equal(m.version, API.version);
  assert.equal(m.base, `/api/${API.line}/${API.version}/`);
});

test('API: every file as its manifest says, and nothing else', () => {
  const m = JSON.parse(readFileSync(join(apiDir, 'manifest.json'), 'utf8'));
  for (const f of m.files) {
    const data = readFileSync(join(apiDir, f.path));
    assert.equal(sha(data), f.sha256, f.path);
    assert.equal(data.length, f.bytes, f.path);
  }
  const listed = new Set(['manifest.json', ...m.files.map((f) => f.path)]);
  assert.deepEqual(walk(apiDir).filter((x) => !listed.has(x)), []);
});

test('API: G17 files match G17\'s own manifest', () => {
  const g = join(apiDir, API.g17);
  const gm = JSON.parse(readFileSync(join(g, 'manifest.json'), 'utf8'));
  for (const f of gm.files) assert.equal(sha(readFileSync(join(g, f.path))), f.sha256, f.path);
});

test('API: this site imports only G17, measures, import-csv and entry-log from it, by exact paths; never agent access', () => {
  const code = (s) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  const uses = new Set();
  for (const p of walk(join(site, 'js')).filter((f) => /\.m?js$/.test(f))) {
    const c = code(readFileSync(join(site, 'js', p), 'utf8'));
    for (const [, ref] of c.matchAll(/(?:from\s+|import\s*\(\s*)'([^']*api\/[^']*)'/g)) uses.add(ref);
    assert.doesNotMatch(c, /agent-grants|qr\.mjs|grants\.json|api\/latest/, p);
  }
  for (const p of walk(site).filter((f) => f.endsWith('.html'))) {
    assert.doesNotMatch(readFileSync(join(site, p), 'utf8'), /agent-grants|qr\.mjs|api\/latest/, p);
  }
  const base = `../api/${API.line}/${API.version}/`;
  assert.deepEqual([...uses].sort(), ALLOWED.map((f) => base + f).sort());
});

test('API: the build leaves the pinned folder byte for byte and references into it unstamped', () => {
  const out = mkdtempSync(join(tmpdir(), 'hm-stamp-'));
  cpSync(site, out, { recursive: true });
  stampAssets(out);
  const m = JSON.parse(readFileSync(join(apiDir, 'manifest.json'), 'utf8'));
  const built = join(out, 'api', API.line, API.version);
  for (const f of m.files) assert.equal(sha(readFileSync(join(built, f.path))), f.sha256, f.path);
  const page = readFileSync(join(out, 'js/records-page.mjs'), 'utf8');
  assert.match(page, /'\.\.\/api\/v0\/v0\.4\/g17\/v0\.10\.0\/index\.mjs'/);
  assert.match(page, /\?v=[0-9a-f]{12}'/, 'this site\'s own modules are still stamped');
});

// The stylesheets.
const root = join(site, 'vendor/health-check');
const pins = readdirSync(root).filter((d) => statSync(join(root, d)).isDirectory());

test('one pinned template commit for the stylesheets', () => assert.deepEqual(pins, ['75fd07e']));

for (const pin of pins) {
  const dir = join(root, pin);
  const manifest = JSON.parse(readFileSync(join(dir, 'MANIFEST.json'), 'utf8'));
  test(`${pin}: manifest names the pinned commit`, () => assert.ok(manifest.commit.startsWith(pin)));
  for (const f of manifest.files) {
    test(`${pin}: ${f.path} is unchanged`, () => assert.equal(sha(readFileSync(join(dir, f.path))), f.sha256));
  }
  test(`${pin}: nothing in the copy outside the manifest`, () => {
    const listed = new Set(['MANIFEST.json', ...manifest.files.map((f) => f.path)]);
    assert.deepEqual(walk(dir).filter((x) => !listed.has(x)), []);
  });
}
