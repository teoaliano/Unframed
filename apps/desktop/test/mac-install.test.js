const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createMacInstaller, relaunchedAfter, waitForExit } = require('../src/updates/mac-install');
const { INSTALL_WATCHDOG_MS } = require('../src/updates/updater');
const { quietLog } = require('./fakes');

const DR = 'identifier "com.teoaliano.unframed" and anchor apple generic and certificate leaf[subject.OU] = N2X3SV5FDD';

function makeApp(dir, version) {
  const contents = path.join(dir, 'Contents');
  fs.mkdirSync(contents, { recursive: true });
  fs.writeFileSync(path.join(contents, 'version'), version);
}

async function waitFor(check, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() >= end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

function recordingLog() {
  const lines = [];
  const at = (level) => (...args) => lines.push(`[${level}] ${args.join(' ')}`);
  return { lines, info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug') };
}

async function setup({ appName = 'Unframed.app', fromVersion = '1.0.0', zipVersion = '1.1.0', verifies = true, zipAppName = 'Unframed.app', handOff, systemOpener, waitMs, log = quietLog } = {}) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'mac-install-'));
  const apps = path.join(root, 'Applications');
  const appPath = path.join(apps, appName);
  makeApp(appPath, fromVersion);
  const zipPath = path.join(root, 'update.zip');
  fs.writeFileSync(zipPath, 'zip');
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'ditto') {
      makeApp(path.join(args.at(-1), zipAppName), zipVersion);
      return { stdout: '' };
    }
    if (cmd === 'codesign' && args[0] === '-d') return { stdout: `# designated => ${DR}\n` };
    if (cmd === 'codesign' && args[0] === '--verify') {
      if (!verifies) throw new Error('code object is not signed at all');
      return { stdout: '' };
    }
    if (cmd === 'open') return { stdout: '' };
    if (cmd === 'plutil') {
      return { stdout: fs.readFileSync(path.join(args.at(-1), '..', 'version'), 'utf8') };
    }
    throw new Error(`unexpected ${cmd}`);
  };
  const opened = path.join(root, 'opened');
  const opener = path.join(root, 'opener.sh');
  fs.writeFileSync(opener, `#!/bin/sh\nprintf '%s' "$*" > '${opened}'\n`, { mode: 0o755 });
  const handOffs = [];
  const handoffLog = path.join(root, 'logs', 'update-handoff.log');
  fs.mkdirSync(path.dirname(handoffLog));
  const installer = createMacInstaller({
    appPath,
    run,
    log,
    handoffLog,
    ...(waitMs ? { waitMs } : {}),
    ...(systemOpener ? {} : { opener }),
    ...(handOff ? { handOff: (args) => handOffs.push(args) } : {}),
  });
  const versionOnDisk = () => fs.readFileSync(path.join(appPath, 'Contents', 'version'), 'utf8');
  const leftovers = () => fs.readdirSync(apps).filter((n) => n !== appName);
  const openedWith = () => (fs.existsSync(opened) ? fs.readFileSync(opened, 'utf8') : null);
  const runningApp = () => {
    const child = spawn('sleep', ['30'], { stdio: 'ignore' });
    return { pid: child.pid, exit: () => child.kill() };
  };
  const install = async () => {
    const running = runningApp();
    await installer.install({ zipPath, version: '1.1.0', pid: running.pid });
    running.exit();
    await waitFor(() => openedWith() !== null);
  };
  const handoffText = () => (fs.existsSync(handoffLog) ? fs.readFileSync(handoffLog, 'utf8') : null);
  return { root, apps, appPath, zipPath, calls, installer, install, handOffs, runningApp, versionOnDisk, leftovers, openedWith, handoffLog, handoffText };
}

test('the update waits for the running app to exit, then swaps the new bundle in and relaunches it', async () => {
  const ctx = await setup();
  const running = ctx.runningApp();
  await ctx.installer.install({ zipPath: ctx.zipPath, version: '1.1.0', pid: running.pid });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(ctx.versionOnDisk(), '1.0.0');
  assert.equal(ctx.openedWith(), null);
  running.exit();
  await waitFor(() => ctx.openedWith() !== null);
  assert.equal(ctx.versionOnDisk(), '1.1.0');
  assert.equal(ctx.openedWith(), ctx.appPath);
});

test('a swap that fails puts the old bundle back and still relaunches the app', async () => {
  const ctx = await setup();
  const running = ctx.runningApp();
  await ctx.installer.install({ zipPath: ctx.zipPath, version: '1.1.0', pid: running.pid });
  const stage = ctx.leftovers()[0];
  fs.rmSync(path.join(ctx.apps, stage, 'Unframed.app', 'Contents'), { recursive: true });
  running.exit();
  await waitFor(() => ctx.openedWith() !== null);
  assert.equal(ctx.versionOnDisk(), '1.0.0');
  assert.equal(ctx.openedWith(), ctx.appPath);
});

test('the app keeps its identity on disk, so a Dock item pinned to it still matches the updated app', async () => {
  const ctx = await setup();
  const before = fs.statSync(ctx.appPath).ino;
  await ctx.install();
  assert.equal(fs.statSync(ctx.appPath).ino, before);
  assert.equal(ctx.versionOnDisk(), '1.1.0');
});

test('the relaunch is a plain open of the app, never a second instance beside the old one', async () => {
  const ctx = await setup({ handOff: true, systemOpener: true });
  await ctx.installer.install({ zipPath: ctx.zipPath, version: '1.1.0', pid: 4242 });
  assert.deepEqual(ctx.handOffs.length, 1);
  const [pid, app, , , opener] = ctx.handOffs[0];
  assert.deepEqual([pid, app, opener], ['4242', ctx.appPath, 'open']);
  assert.equal(typeof ctx.installer.relaunch, 'undefined');
});

test('the helper waits for the app to quit as long as the install watchdog does', async () => {
  const ctx = await setup({ handOff: true });
  await ctx.installer.install({ zipPath: ctx.zipPath, version: '1.1.0', pid: 4242 });
  assert.equal(ctx.handOffs[0][5], String(INSTALL_WATCHDOG_MS / 1000));
  assert.equal(ctx.handOffs[0][6], ctx.handoffLog);
});

test('an app still running when the wait runs out keeps its bundle, and the helper logs why', async () => {
  const ctx = await setup({ waitMs: 1000 });
  const running = ctx.runningApp();
  try {
    await ctx.installer.install({ zipPath: ctx.zipPath, version: '1.1.0', pid: running.pid });
    await waitFor(() => ctx.openedWith() !== null);
    assert.equal(ctx.versionOnDisk(), '1.0.0');
    assert.match(ctx.handoffText(), new RegExp(`\\[warn\\] process ${running.pid} still running after 1s`));
  } finally {
    running.exit();
  }
});

test('the helper logs each step, and the next launch moves those lines into the app log', async () => {
  const log = recordingLog();
  const ctx = await setup({ log });
  await ctx.install();
  assert.match(ctx.handoffText(), /\[info\] waiting up to \d+s for process \d+ to exit/);
  assert.match(ctx.handoffText(), /\[info\] replaced .*Unframed\.app/);
  assert.match(ctx.handoffText(), /\[info\] opening .*Unframed\.app/);
  log.lines.length = 0;
  await ctx.installer.cleanup();
  assert.equal(ctx.handoffText(), null);
  assert.ok(log.lines.some((l) => /^\[info\] update handoff at \S+Z: replaced /.test(l)), log.lines.join('\n'));
});

test('a failed swap is logged with the reason, and relayed as an error on the next launch', async () => {
  const log = recordingLog();
  const ctx = await setup({ log });
  const running = ctx.runningApp();
  await ctx.installer.install({ zipPath: ctx.zipPath, version: '1.1.0', pid: running.pid });
  const stage = ctx.leftovers()[0];
  fs.rmSync(path.join(ctx.apps, stage, 'Unframed.app', 'Contents'), { recursive: true });
  running.exit();
  await waitFor(() => ctx.openedWith() !== null);
  assert.match(ctx.handoffText(), /\[error\] could not move the new bundle in, put the old one back/);
  await ctx.installer.cleanup();
  assert.ok(log.lines.some((l) => /^\[error\] update handoff at \S+Z: could not move the new bundle in/.test(l)), log.lines.join('\n'));
  assert.ok(log.lines.some((l) => /^\[warn\] update handoff: mv: /.test(l)), log.lines.join('\n'));
});

test('the helper still swaps and relaunches when it has no log to write to', async () => {
  const ctx = await setup();
  fs.rmSync(path.dirname(ctx.handoffLog), { recursive: true });
  await ctx.install();
  assert.equal(ctx.versionOnDisk(), '1.1.0');
  assert.equal(ctx.openedWith(), ctx.appPath);
});

test('the helper still swaps and relaunches when its log path cannot be opened for writing', async () => {
  const ctx = await setup();
  fs.mkdirSync(ctx.handoffLog);
  await ctx.install();
  assert.equal(ctx.versionOnDisk(), '1.1.0');
  assert.equal(ctx.openedWith(), ctx.appPath);
});

test('the new bundle must satisfy the running app’s designated requirement', async () => {
  const ctx = await setup({ handOff: true });
  await ctx.installer.install({ zipPath: ctx.zipPath, version: '1.1.0' });
  const verify = ctx.calls.find((c) => c[0] === 'codesign' && c[1] === '--verify');
  assert.ok(verify.includes('--deep') && verify.includes('--strict'));
  assert.equal(verify[verify.indexOf('-R') + 1], `=${DR}`);
});

test('a bundle that fails verification is never installed and leaves nothing behind', async () => {
  const ctx = await setup({ verifies: false, handOff: true });
  await assert.rejects(ctx.installer.install({ zipPath: ctx.zipPath, version: '1.1.0' }), /not signed/);
  assert.equal(ctx.versionOnDisk(), '1.0.0');
  assert.deepEqual(ctx.leftovers(), []);
  assert.deepEqual(ctx.handOffs, []);
});

test('a bundle carrying a different version than offered is refused', async () => {
  const ctx = await setup({ zipVersion: '0.9.0', handOff: true });
  await assert.rejects(ctx.installer.install({ zipPath: ctx.zipPath, version: '1.1.0' }), /0\.9\.0/);
  assert.equal(ctx.versionOnDisk(), '1.0.0');
  assert.deepEqual(ctx.leftovers(), []);
  assert.deepEqual(ctx.handOffs, []);
});

test('an archive without exactly one app is refused', async () => {
  const ctx = await setup({ zipAppName: 'Other/thing', handOff: true });
  await assert.rejects(ctx.installer.install({ zipPath: ctx.zipPath, version: '1.1.0' }), /app bundle/);
  assert.equal(ctx.versionOnDisk(), '1.0.0');
});

test('a renamed app is updated under its own name', async () => {
  const ctx = await setup({ appName: 'My Unframed.app' });
  await ctx.install();
  assert.equal(ctx.versionOnDisk(), '1.1.0');
  assert.deepEqual(fs.readdirSync(ctx.apps).filter((n) => n.endsWith('.app')), ['My Unframed.app']);
});

test('a translocated or read-only app cannot install in place', async () => {
  const ctx = await setup();
  assert.equal(await ctx.installer.canInstall(), true);
  const translocated = createMacInstaller({
    appPath: '/private/var/folders/x/AppTranslocation/ABC/d/Unframed.app',
    run: async () => ({ stdout: '' }),
    log: quietLog,
  });
  assert.equal(await translocated.canInstall(), false);
  await fsp.chmod(ctx.apps, 0o555);
  try {
    assert.equal(await ctx.installer.canInstall(), false);
  } finally {
    await fsp.chmod(ctx.apps, 0o755);
  }
});

test('cleanup removes what an earlier install left beside the app', async () => {
  const ctx = await setup();
  await ctx.install();
  assert.equal(ctx.leftovers().length, 1);
  await ctx.installer.cleanup();
  assert.deepEqual(ctx.leftovers(), []);
  assert.equal(ctx.versionOnDisk(), '1.1.0');
});

test('an instance relaunched by an older installer knows which process to wait for', () => {
  assert.equal(relaunchedAfter(['/x/Unframed', '--unframed-relaunch-after=4242']), 4242);
  assert.equal(relaunchedAfter(['/x/Unframed']), null);
  assert.equal(relaunchedAfter(['/x/Unframed', '--unframed-relaunch-after=nope']), null);
});

test('the relaunched instance waits for the old process to exit, but not forever', async () => {
  let checks = 0;
  const alive = () => ++checks < 3;
  assert.equal(await waitForExit(4242, { alive, everyMs: 1, timeoutMs: 1000 }), true);
  assert.equal(checks, 3);
  assert.equal(await waitForExit(4242, { alive: () => true, everyMs: 1, timeoutMs: 20 }), false);
});
