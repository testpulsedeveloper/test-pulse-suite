/**
 * @file undefinedIdentifiers.test.js
 * @description v5.18.2 — catches calls to functions / variables that do not exist in the screens
 * (e.g. a function renamed in one place but not where it is used). Vite builds such code without
 * complaining and it only fails when the button is clicked. Uses Babel's scope analysis: every
 * referenced identifier must be declared in the file, imported, or be a known browser global.
 * Run with: node --test tests/undefinedIdentifiers.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../static/hello-world/package.json', import.meta.url));
const { parse } = require('@babel/parser');
const traverse = require('@babel/traverse').default;

const GLOBALS = new Set(('window document navigator console setTimeout clearTimeout setInterval clearInterval Promise JSON Math Date Number String Boolean Array Object Set Map WeakMap Symbol Error TypeError RegExp parseInt parseFloat isNaN isFinite encodeURIComponent decodeURIComponent encodeURI escape unescape URL URLSearchParams Blob File FileReader FormData Uint8Array ArrayBuffer DataView TextEncoder TextDecoder atob btoa fetch localStorage sessionStorage indexedDB requestAnimationFrame cancelAnimationFrame getComputedStyle globalThis Intl undefined NaN Infinity Event CustomEvent KeyboardEvent MouseEvent DragEvent ClipboardItem DataTransfer Image Node Element HTMLElement HTMLInputElement MutationObserver ResizeObserver IntersectionObserver performance location history alert confirm prompt crypto queueMicrotask structuredClone AbortController Response Request Headers DOMParser XMLSerializer Range Selection getSelection matchMedia screen devicePixelRatio process module require exports __dirname arguments Reflect Proxy BigInt Function EvalError SyntaxError ReferenceError RangeError Float32Array Int32Array Uint16Array Uint32Array Int8Array Int16Array Float64Array Uint8ClampedArray WeakSet WeakRef AggregateError').split(/\s+/));

const DIRS = ['static/hello-world/src/views', 'static/hello-world/src/components', 'static/hello-world/src/utils', 'static/hello-world/src'];

function undefinedIn(file) {
  const code = readFileSync(file, 'utf8');
  const ast = parse(code, { sourceType: 'module', plugins: ['jsx'] });
  const missing = new Set();
  traverse(ast, {
    ReferencedIdentifier(path) {
      const name = path.node.name;
      if (path.parentPath.isJSXMemberExpression() || path.isJSXIdentifier() && /^[a-z]/.test(name)) return; // <div>, <foo.bar>
      if (GLOBALS.has(name) || path.scope.hasBinding(name, true)) return;
      missing.add(`${name} (línea ${path.node.loc?.start.line})`);
    }
  });
  return [...missing];
}

test('no screen references a function or variable that does not exist', () => {
  const problems = [];
  for (const dir of DIRS) {
    for (const f of readdirSync(dir).filter(x => /\.(jsx|js)$/.test(x))) {
      const miss = undefinedIn(`${dir}/${f}`);
      if (miss.length) problems.push(`${dir}/${f}: ${miss.slice(0, 8).join(', ')}`);
    }
  }
  assert.deepEqual(problems, []);
});
