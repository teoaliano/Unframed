const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { OPEN_LINK_EVENT, isDesignLink, linkIn, openLinkScript, createLinkRouter, holdOnReload, registerLinks } = require('../src/links');

const LINK = 'unframed://project/brand-kit/page/landing';

function router(opts = {}) {
  const delivered = [];
  let clock = 0;
  const r = createLinkRouter({ deliver: (url) => delivered.push(url), now: () => clock, ...opts });
  return { r, delivered, advance: (ms) => (clock += ms) };
}

function fakeApp() {
  const app = new EventEmitter();
  app.registered = [];
  app.setAsDefaultProtocolClient = (...args) => app.registered.push(args);
  return app;
}

test('a design link is an unframed://project/ URL, found anywhere in argv', () => {
  assert.equal(isDesignLink(LINK), true);
  assert.equal(isDesignLink('UNFRAMED://project/x'), true);
  assert.equal(isDesignLink('unframed-update://install'), false);
  assert.equal(isDesignLink('https://example.com'), false);
  assert.equal(isDesignLink(undefined), false);
  assert.equal(linkIn(['/Applications/Unframed.app/Contents/MacOS/Unframed', '--flag', LINK]), LINK);
  assert.equal(linkIn(['electron', '.']), undefined);
  assert.equal(linkIn(undefined), undefined);
});

test('a link that arrives before the page has loaded waits, then goes in order once it is ready', () => {
  const { r, delivered } = router();
  assert.equal(r.open(LINK), true);
  assert.equal(r.open('unframed://project/other'), true);
  assert.deepEqual(delivered, []);
  r.ready();
  assert.deepEqual(delivered, [LINK, 'unframed://project/other']);
  r.open('unframed://project/third');
  assert.deepEqual(delivered.at(-1), 'unframed://project/third');
});

test('the same link twice within two seconds goes once, and again after that', () => {
  const { r, delivered, advance } = router();
  r.ready();
  r.open(LINK);
  advance(500);
  r.open(` ${LINK} `);
  assert.deepEqual(delivered, [LINK]);
  advance(2000);
  r.open(LINK);
  assert.deepEqual(delivered, [LINK, LINK]);
});

test('a reload holds links until the page is ready again; anything else is refused', () => {
  const { r, delivered } = router();
  r.ready();
  r.hold();
  r.open(LINK);
  assert.deepEqual(r.pending(), [LINK]);
  r.ready();
  assert.deepEqual(delivered, [LINK]);
  assert.equal(r.open('https://example.com'), false);
  assert.equal(r.open('unframed-update://download'), false);
});

test('only a main-frame page load holds links; an iframe, an in-page change or a design link does not', () => {
  const webContents = new EventEmitter();
  const { r, delivered } = router();
  holdOnReload(webContents, r);
  r.ready();
  webContents.emit('did-start-loading');
  webContents.emit('did-start-navigation', { url: 'http://127.0.0.1:4000/page.html', isMainFrame: false, isSameDocument: false });
  webContents.emit('did-start-navigation', { url: 'http://127.0.0.1:4000/#x', isMainFrame: true, isSameDocument: true });
  webContents.emit('did-start-navigation', { url: LINK, isMainFrame: true, isSameDocument: false });
  r.open(LINK);
  assert.deepEqual(delivered, [LINK]);
  webContents.emit('did-start-navigation', { url: 'http://127.0.0.1:4000/', isMainFrame: true, isSameDocument: false });
  r.open('unframed://project/other');
  assert.deepEqual(r.pending(), ['unframed://project/other']);
});

test('cold start: a link in the launch argv is opened, and dev registers the scheme with its app path', () => {
  const app = fakeApp();
  const { r, delivered } = router();
  registerLinks({ app, router: r, argv: ['Unframed', LINK], focus() {}, packaged: false, execPath: '/electron', appArgs: ['/app'] });
  assert.deepEqual(app.registered, [['unframed', '/electron', ['/app']]]);
  assert.deepEqual(r.pending(), [LINK]);
  r.ready();
  assert.deepEqual(delivered, [LINK]);
});

test('a packaged build leaves registration to its Info.plist and installer', () => {
  const app = fakeApp();
  registerLinks({ app, router: router().r, argv: [], focus() {}, packaged: true, execPath: '/x', appArgs: [] });
  assert.deepEqual(app.registered, []);
});

test('running: macOS open-url and a second instance on Windows or Linux open the link and focus the window', () => {
  const app = fakeApp();
  const { r, delivered } = router();
  let focused = 0;
  registerLinks({ app, router: r, argv: [], focus: () => focused++, packaged: true, execPath: '/x', appArgs: [] });
  r.ready();
  const event = { prevented: false, preventDefault() { this.prevented = true; } };
  app.emit('open-url', event, LINK);
  assert.equal(event.prevented, true);
  assert.equal(focused, 1);
  app.emit('second-instance', {}, ['Unframed.exe', 'unframed://project/other']);
  app.emit('second-instance', {}, ['Unframed.exe']);
  assert.deepEqual(delivered, [LINK, 'unframed://project/other']);
  app.emit('open-url', { preventDefault() {} }, 'unframed://nothing');
  assert.equal(focused, 1);
});

test('the script dispatches the event the web listens for, with the link as its detail', () => {
  const contract = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'packages', 'contracts', 'src', 'ipc.ts'), 'utf8');
  assert.match(contract, new RegExp(`OPEN_LINK_EVENT = "${OPEN_LINK_EVENT}"`));
  const seen = [];
  class CustomEvent {
    constructor(type, init) {
      this.type = type;
      this.detail = init.detail;
    }
  }
  const window = { dispatchEvent: (event) => seen.push([event.type, event.detail]) };
  const tricky = 'unframed://project/x/page/a"b\'</script>';
  vm.runInNewContext(openLinkScript(tricky), { window, CustomEvent });
  assert.deepEqual(seen, [[OPEN_LINK_EVENT, tricky]]);
});
