const { app, autoUpdater: nativeUpdater, BrowserWindow, dialog, powerSaveBlocker, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createLog, createRecordStore } = require('./log');
const { createEngine } = require('./engine');
const { createLifecycle } = require('./lifecycle');
const { createWindow } = require('./window');
const { createKeepAwake } = require('./keep-awake');
const { channelOf } = require('./channel');
const { createUpdater } = require('./updates/updater');
const { createMacInstaller, relaunchedAfter, waitForExit } = require('./updates/mac-install');
const { paintScript, DOWNLOAD_URL, INSTALL_URL } = require('./updates/pill');
const { createLinkRouter, openLinkScript, registerLinks } = require('./links');

const mac = process.platform === 'darwin';
const ENGINE_FAILURE_CHECK_MS = 15000;

const channel = channelOf(require('../package.json'), process.env);
if (channel.dataFolder) app.setPath('userData', path.join(app.getPath('appData'), channel.dataFolder));

let linkWindow = null;
const links = createLinkRouter({
  deliver: (url) => {
    if (linkWindow && !linkWindow.isDestroyed()) linkWindow.webContents.executeJavaScript(openLinkScript(url)).catch(() => {});
  },
});
registerLinks({
  app,
  router: links,
  argv: process.argv,
  focus: () => {
    if (!linkWindow || linkWindow.isDestroyed()) return;
    if (linkWindow.isMinimized()) linkWindow.restore();
    linkWindow.focus();
  },
  packaged: app.isPackaged,
  execPath: process.execPath,
  appArgs: app.isPackaged ? [] : [path.resolve(process.argv[1] || '.')],
});

function boot() {
  const userData = app.getPath('userData');
  const log = createLog({ dir: path.join(userData, 'logs') });
  log.info(`${app.getName()} ${app.getVersion()} starting from ${process.execPath}`);

  const engineDir =
    process.env.UNFRAMED_ENGINE_DIR ||
    (app.isPackaged
      ? path.join(process.resourcesPath, 'app.asar', 'node_modules', 'unframed')
      : path.join(__dirname, '..', 'node_modules', 'unframed'));
  const outputDir = path.join(app.getPath('pictures'), channel.outputFolder);
  const esbuildDir = path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', '@esbuild');
  const esbuildBinary = app.isPackaged
    ? {
        ESBUILD_BINARY_PATH:
          process.platform === 'win32'
            ? path.join(esbuildDir, `win32-${process.arch}`, 'esbuild.exe')
            : path.join(esbuildDir, `${process.platform}-${process.arch}`, 'bin', 'esbuild'),
      }
    : {};

  const engine = createEngine({
    script: path.join(engineDir, 'server', 'index.js'),
    execPath: process.execPath,
    log,
    // Hosting contract (spec 01): installed engines read these exact variable names.
    env: {
      ...process.env,
      ...esbuildBinary,
      ...channel.engineEnv,
      ELECTRON_RUN_AS_NODE: '1',
      UNFRAMED_DATA_DIR: userData,
      UNFRAMED_CLIENT_DIST: path.join(engineDir, 'client', 'dist'),
      OUTPUT_DIR: outputDir,
      PORT: '0',
    },
  });

  const keepAwake = createKeepAwake(powerSaveBlocker);
  app.on('before-quit', () => keepAwake.set(false));

  let win = null;
  const destroyWindows = () => BrowserWindow.getAllWindows().forEach((w) => w.destroy());
  const lifecycle = createLifecycle({ app, nativeUpdater, engine, log, destroyWindows });
  lifecycle.register();

  const { autoUpdater } = require('electron-updater');
  const appBundle = path.resolve(process.execPath, '..', '..', '..');
  const macInstaller = mac && app.isPackaged ? createMacInstaller({ appPath: appBundle, log }) : null;

  async function installInPlace({ file, version }) {
    if (!file || !(await macInstaller.canInstall())) {
      log.warn(`cannot replace ${appBundle} in place, handing the install to Squirrel`);
      autoUpdater.quitAndInstall(true, true);
      return;
    }
    await macInstaller.install({ zipPath: file, version });
    await macInstaller.relaunch().catch((err) => {
      log.warn(`could not relaunch through LaunchServices, relaunching directly: ${err.message}`);
      app.relaunch();
    });
    app.quit();
  }

  const updates = createUpdater({
    updater: autoUpdater,
    log,
    version: app.getVersion(),
    records: createRecordStore(path.join(userData, 'desktop-update-install.json')),
    prepareInstall: () => {
      keepAwake.set(false);
      return engine.stop();
    },
    recoverInstall: async () => {
      if (!win || win.isDestroyed()) return;
      const port = await startEngine();
      await win.loadURL(`http://127.0.0.1:${port}`);
    },
    applyUpdate: macInstaller ? installInPlace : undefined,
    onChange: (state) => paint(state),
  });

  function paint(state = updates.state()) {
    if (!win || win.isDestroyed()) return;
    win.webContents.executeJavaScript(paintScript(state)).catch(() => {});
  }

  function onAppUrl(url) {
    if (links.open(url)) return;
    if (url === DOWNLOAD_URL) updates.download();
    if (url === INSTALL_URL) updates.install();
  }

  function revealFiles(files) {
    if (!Array.isArray(files) || !files.length) return;
    if (!files.every((f) => typeof f === 'string' && path.isAbsolute(f))) return;
    if (files.length > 1) return shell.openPath(path.dirname(files[0]));
    let isDir = false;
    try {
      isDir = fs.statSync(files[0]).isDirectory();
    } catch {
      return;
    }
    if (isDir) shell.openPath(files[0]);
    else shell.showItemInFolder(files[0]);
  }

  engine.onMessage((msg) => {
    if (msg?.type === 'reveal') revealFiles(msg.files);
    if (msg?.type === 'keep-awake') keepAwake.set(msg.on === true);
  });

  engine.onUnexpectedExit((code, signal) => {
    keepAwake.set(false);
    if (lifecycle.quitting() || updates.state().status === 'installing') return;
    fatal(`The engine stopped unexpectedly (${signal || `code ${code}`}).`);
  });

  async function startEngine() {
    const { port } = await engine.start();
    return port;
  }

  function fatal(message) {
    log.error(message);
    dialog.showErrorBox('Unframed', message);
    app.exit(1);
  }

  async function engineFailed(message) {
    log.error(message);
    if (!app.isPackaged || !channel.updates) return fatal(message);
    updates.check();
    await Promise.race([updates.firstCheck(), new Promise((r) => setTimeout(r, ENGINE_FAILURE_CHECK_MS))]);
    const state = updates.state();
    const version = state.downloadedVersion || (state.status === 'available' ? state.availableVersion : null);
    if (!version) return fatal(message);

    const { response } = await dialog.showMessageBox({
      type: 'error',
      title: 'Unframed',
      message: 'Unframed could not start.',
      detail: `${message}\n\nVersion ${version} is available and may fix this. Unframed will download it and restart.`,
      buttons: [`Install version ${version}`, 'Quit'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0) return app.exit(1);
    if (updates.state().status === 'available') await updates.download();
    if (updates.state().status !== 'downloaded' || !(await updates.install())) {
      return fatal(`${message}\n\nVersion ${version} could not be installed: ${updates.state().message || 'unknown error'}`);
    }
  }

  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(async () => {
    if (app.isPackaged && channel.updates) updates.enable();
    if (macInstaller) macInstaller.cleanup();
    fs.mkdirSync(outputDir, { recursive: true });

    let port;
    try {
      port = await startEngine();
    } catch (err) {
      return engineFailed(`${err.message}\n\nEngine: ${engineDir}`);
    }

    win = createWindow({
      url: `http://127.0.0.1:${port}`,
      onAppUrl,
      onLoad: () => {
        paint();
        links.ready();
      },
      log,
    });
    linkWindow = win;
    win.webContents.on('did-start-loading', () => links.hold());
    win.on('closed', () => {
      links.hold();
      linkWindow = null;
      win = null;
    });
  });
}

const previousInstance = relaunchedAfter(process.argv);
(previousInstance ? waitForExit(previousInstance) : Promise.resolve()).then(() => {
  if (app.requestSingleInstanceLock()) boot();
  else app.quit();
});
