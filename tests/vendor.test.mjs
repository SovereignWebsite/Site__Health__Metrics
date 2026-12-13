// Every file copied from Site__Template__Health-Check matches the sha256 made from the template at the pinned
// commit (MANIFEST.json, written by tools/sync-template.sh). An edit to a copy fails the deploy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const root = new URL('../site/vendor/health-check/', import.meta.url).pathname;
const pins = readdirSync(root).filter((d) => statSync(join(root, d)).isDirectory());

test('one pinned template commit', () => assert.deepEqual(pins, ['8646e94']));

for (const pin of pins) {
  const dir = join(root, pin);
  const manifest = JSON.parse(readFileSync(join(dir, 'MANIFEST.json'), 'utf8'));
  test(`${pin}: manifest names the pinned commit`, () => assert.ok(manifest.commit.startsWith(pin)));
  for (const f of manifest.files) {
    test(`${pin}: ${f.path} is unchanged`, () => {
      const data = readFileSync(join(dir, f.path));
      assert.equal(createHash('sha256').update(data).digest('hex'), f.sha256);
    });
  }
  test(`${pin}: nothing in the copy outside the manifest`, () => {
    const listed = new Set(['MANIFEST.json', ...manifest.files.map((f) => f.path)]);
    const walk = (d, p = '') => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n), `${p}${n}/`) : [`${p}${n}`]));
    assert.deepEqual(walk(dir).filter((x) => !listed.has(x)), []);
  });
  test(`${pin}: g17 files match g17's own manifest`, () => {
    const g = JSON.parse(readFileSync(join(dir, 'vendor/g17/v0.8.0/manifest.json'), 'utf8'));
    for (const f of g.files.filter((x) => !x.path.startsWith('notes/'))) {
      const data = readFileSync(join(dir, 'vendor/g17/v0.8.0', f.path));
      assert.equal(createHash('sha256').update(data).digest('hex'), f.sha256, f.path);
    }
  });
}
