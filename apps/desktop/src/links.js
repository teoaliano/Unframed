const SCHEME = 'unframed';
const LINK_PREFIX = 'unframed://project/';
// Hosting contract: the web listens for this event on window, with the link as its detail.
const OPEN_LINK_EVENT = 'unframed:open-link';
const REPEAT_MS = 2000;

const isDesignLink = (value) => typeof value === 'string' && value.trim().toLowerCase().startsWith(LINK_PREFIX);

const linkIn = (argv) => (Array.isArray(argv) ? argv.find(isDesignLink)?.trim() : undefined);

const openLinkScript = (url) =>
  `window.dispatchEvent(new CustomEvent(${JSON.stringify(OPEN_LINK_EVENT)}, { detail: ${JSON.stringify(url)} }));`;

function createLinkRouter({ deliver, now = Date.now, repeatMs = REPEAT_MS }) {
  let ready = false;
  let last = { url: null, at: -Infinity };
  const pending = [];

  function open(url) {
    if (!isDesignLink(url)) return false;
    const link = url.trim();
    const at = now();
    if (link === last.url && at - last.at < repeatMs) return true;
    last = { url: link, at };
    if (ready) deliver(link);
    else pending.push(link);
    return true;
  }

  function markReady() {
    ready = true;
    for (const link of pending.splice(0)) deliver(link);
  }

  return { open, ready: markReady, hold: () => (ready = false), pending: () => [...pending] };
}

function holdOnReload(webContents, router) {
  webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument && !isDesignLink(details.url)) router.hold();
  });
}

function registerLinks({ app, router, argv, focus, packaged, execPath, appArgs }) {
  if (!packaged) app.setAsDefaultProtocolClient(SCHEME, execPath, appArgs);
  app.on('open-url', (event, url) => {
    event.preventDefault();
    if (router.open(url)) focus();
  });
  app.on('second-instance', (_event, secondArgv) => {
    const link = linkIn(secondArgv);
    if (link) router.open(link);
  });
  const first = linkIn(argv);
  if (first) router.open(first);
}

module.exports = { SCHEME, OPEN_LINK_EVENT, isDesignLink, linkIn, openLinkScript, createLinkRouter, holdOnReload, registerLinks };
