const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { engineDrift } = require('../build/check-engine');

function modules(packages) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-engine-'));
  for (const [dir, manifest] of Object.entries(packages)) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, dir, 'package.json'), JSON.stringify(manifest));
  }
  return root;
}

test('an install that matches the engine has no drift', () => {
  const root = modules({
    unframed: { version: '0.9.0', dependencies: { gsap: '3.15.0', 'puppeteer-core': '25.12.0' } },
    gsap: { version: '3.15.0' },
    'unframed/node_modules/puppeteer-core': { version: '25.12.0' },
    'puppeteer-core': { version: '24.0.0' },
  });
  assert.deepEqual(engineDrift(root), { version: '0.9.0', drift: [] });
});

test('a stale lockfile shows as drift, so the app never ships dependencies the engine did not ask for', () => {
  const root = modules({
    unframed: { version: '0.9.0', dependencies: { gsap: '3.16.0', ws: '8.22.0' } },
    gsap: { version: '3.15.0' },
  });
  assert.deepEqual(engineDrift(root).drift, [
    { name: 'gsap', wanted: '3.16.0', installed: '3.15.0' },
    { name: 'ws', wanted: '8.22.0', installed: null },
  ]);
});
