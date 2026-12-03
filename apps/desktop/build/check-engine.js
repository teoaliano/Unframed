const fs = require('node:fs');
const path = require('node:path');

function installedVersion(modules, engineDir, name) {
  for (const dir of [path.join(engineDir, 'node_modules'), modules]) {
    const manifest = path.join(dir, name, 'package.json');
    if (fs.existsSync(manifest)) return JSON.parse(fs.readFileSync(manifest, 'utf8')).version;
  }
  return null;
}

function engineDrift(modules) {
  const engineDir = path.join(modules, 'unframed');
  const engine = JSON.parse(fs.readFileSync(path.join(engineDir, 'package.json'), 'utf8'));
  const drift = Object.entries(engine.dependencies ?? {})
    .map(([name, wanted]) => ({ name, wanted, installed: installedVersion(modules, engineDir, name) }))
    .filter(({ wanted, installed }) => wanted !== installed);
  return { version: engine.version, drift };
}

module.exports = { engineDrift };

if (require.main === module) {
  const { version, drift } = engineDrift(path.resolve(process.argv[2] ?? 'node_modules'));
  process.stdout.write(`engine ${version}\n`);
  if (drift.length) {
    for (const { name, wanted, installed } of drift) process.stderr.write(`${name}: the engine asks for ${wanted}, npm installed ${installed ?? 'nothing'}\n`);
    process.stderr.write('apps/desktop/package-lock.json is stale: run pnpm build at the root, then npm install in apps/desktop, and commit the lockfile.\n');
    process.exit(1);
  }
}
