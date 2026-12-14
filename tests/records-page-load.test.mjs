// The records page at load, for a person still signed in (a sibling site's defect, cl-1.health.mykneescore cf371c5):
// the sign-in card must stay hidden until resume() has settled, then show only if the records did not open.
// The page module needs a browser, so this reads its source for the order; the behaviour was also checked in Chromium.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../site/js/records-page.mjs', import.meta.url), 'utf8');
const body = (name) => { const i = src.indexOf(`function ${name}(`); assert.ok(i > -1, name); return src.slice(i, src.indexOf('\n}\n', i)); };

test('init hands the load to resumeFirst, not straight to resumeKept', () => {
  const init = body('init');
  assert.match(init, /resumeFirst\(\);/);
  assert.doesNotMatch(init, /resumeKept\(\)/);
});

test('resumeFirst hides the card before resume, shows it only after it settles or the wait ends, and never over the records', () => {
  const f = body('resumeFirst');
  const hide = f.indexOf("$('signin').hidden = true"), run = f.indexOf('resumeKept()'), fin = f.indexOf('.finally(');
  assert.ok(hide > -1 && hide < run, 'hidden before resume starts');
  assert.ok(fin > run, 'shown in finally');
  assert.match(f, /setTimeout\(show, RESUME_WAIT_MS\)/);
  assert.match(f, /if \(!\$\('app'\)\.hidden\) return;/, 'not shown when the records opened');
  assert.match(src, /const RESUME_WAIT_MS = \d+;/);
});
