/**
 * @file hooksOrder.test.js
 * @description v5.16.1 — React hooks must never be declared after an early `return` of a component
 * (React error #310: "Rendered more hooks than during the previous render"). Checks the AREX
 * screens: in each file, no top-level `useState / useEffect / useMemo / useRef` line appears after
 * the first top-level `if (…) return` of the component.
 * Run with: node --test tests/hooksOrder.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const DIR = 'static/hello-world/src/components';
const files = readdirSync(DIR).filter(f => /^Arex.*\.jsx$/.test(f));

test('AREX components declare every hook before their first early return', () => {
  assert.ok(files.length >= 6);
  for (const f of files) {
    const lines = readFileSync(`${DIR}/${f}`, 'utf8').split('\n');
    const firstReturn = lines.findIndex(l => /^ {2}if \(.*\) return\b/.test(l));
    if (firstReturn < 0) continue;
    const lateHook = lines.slice(firstReturn).findIndex(l => /^ {2}(const .*= )?use(State|Effect|Memo|Ref|Callback)\(/.test(l));
    assert.equal(lateHook, -1, `${f}: hook declared after the early return on line ${firstReturn + 1}`);
  }
});
