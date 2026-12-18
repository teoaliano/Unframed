import { execFileSync } from "node:child_process";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fakeShell } from "./agentFakes.ts";
import { makeTempDir } from "./engineProcess.ts";
import type { TestRpcClient } from "./rpcClient.ts";

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

export const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: gitEnv, stdio: ["ignore", "pipe", "pipe"] }).toString();

export const FAKE_DEV_SERVER = `const http = require("node:http");
const crypto = require("node:crypto");
const args = process.argv.slice(2);
if (process.env.FAKE_DEV_EXIT_CODE) {
  if (process.env.FAKE_DEV_EXIT_LINE) console.error(process.env.FAKE_DEV_EXIT_LINE);
  console.error("fake dev server: giving up");
  process.exit(Number(process.env.FAKE_DEV_EXIT_CODE));
}
if (process.env.FAKE_DEV_SUPERVISOR) {
  const request = { node: process.execPath, argv: [__filename, ...args], cwd: process.cwd(), env: { ...process.env, FAKE_DEV_SUPERVISOR: "" } };
  require("node:fs").writeFileSync(require("node:path").join(process.env.FAKE_DEV_SUPERVISOR, "request.json"), JSON.stringify(request));
  setInterval(() => undefined, 1000);
  process.on("SIGTERM", () => process.exit(0));
  return;
}
if (process.env.FAKE_DEV_DAEMON === "launch") {
  require("node:child_process").spawn(process.execPath, [__filename, ...args], { detached: true, stdio: "ignore", env: { ...process.env, FAKE_DEV_DAEMON: "hop", FAKE_DEV_DETACHED: process.env.FAKE_DEV_ORPHAN ? "" : String(process.pid) } }).unref();
  if (process.env.FAKE_DEV_LAUNCHER_PID) require("node:fs").writeFileSync(process.env.FAKE_DEV_LAUNCHER_PID, String(process.pid));
  setInterval(() => undefined, 1000);
  process.on("SIGTERM", () => process.exit(0));
  return;
}
if (process.env.FAKE_DEV_DAEMON === "hop") {
  require("node:child_process").spawn(process.execPath, [__filename, ...args], { stdio: "ignore", env: { ...process.env, FAKE_DEV_DAEMON: "served" } }).unref();
  process.exit(0);
}
if (process.env.FAKE_DEV_LINGER_MS && !process.env.FAKE_DEV_DETACHED) {
  const child = require("node:child_process").spawn(process.execPath, [__filename, ...args], { detached: true, stdio: "inherit", env: { ...process.env, FAKE_DEV_DETACHED: String(process.pid) } });
  process.on("SIGTERM", () => {
    child.kill("SIGTERM");
    process.exit(0);
  });
  return;
}
const flag = args.indexOf("--port");
const given = flag >= 0 ? args[flag + 1] : process.env.PORT;
if (process.env.FAKE_DEV_REPORT_PORT) require("node:fs").writeFileSync(process.env.FAKE_DEV_REPORT_PORT, String(given));
if (process.env.FAKE_DEV_SERVED_PID) require("node:fs").writeFileSync(process.env.FAKE_DEV_SERVED_PID, String(process.pid));
const port = Number(process.env.FAKE_DEV_LISTEN_PORT || given || 3000);
const host = process.env.FAKE_DEV_HOST || "127.0.0.1";
if (process.env.FAKE_DEV_TAKEN_TIMES) {
  const fs = require("node:fs");
  const count = Number(fs.existsSync(".fake-taken") ? fs.readFileSync(".fake-taken", "utf8") : "0");
  if (count < Number(process.env.FAKE_DEV_TAKEN_TIMES)) {
    fs.writeFileSync(".fake-taken", String(count + 1));
    console.error("Error: listen EADDRINUSE: address already in use 127.0.0.1:" + (port + 1));
    process.exit(1);
  }
}
if (process.env.FAKE_DEV_COMPANION) {
  http.createServer((req, res) => res.end("companion")).listen(port + 1, "127.0.0.1", () => console.log("  Companion server  →  http://localhost:" + (port + 1)));
}
const APP_PAGE = [
  "<!doctype html><html><head><title>Fake app</title></head><body>",
  "<h1>Fake app</h1>",
  "<button id=\\"menu-button\\" aria-haspopup=\\"menu\\" onclick=\\"document.getElementById('menu').hidden = false\\">Menu</button>",
  "<div id=\\"menu\\" role=\\"menu\\" hidden><div role=\\"menuitem\\" tabindex=\\"-1\\">Settings</div></div>",
  "<label>Search <input id=\\"search-box\\" oninput=\\"document.getElementById('echo').textContent = this.value\\"></label><p id=\\"echo\\"></p>",
  "<a id=\\"about\\" href=\\"/app/about\\" onclick=\\"event.preventDefault(); history.pushState({}, '', '/app/about'); document.getElementById('where').textContent = location.pathname\\">About</a>",
  "<p id=\\"where\\"></p>",
  "<p id=\\"list-state\\">Loading items</p><ul id=\\"items\\"></ul>",
  "<script>",
  "document.getElementById('where').textContent = location.pathname;",
  "fetch('/api/items').then(function (r) { return r.json(); }).then(function (items) {",
  "  document.getElementById('list-state').textContent = items.length === 0 ? 'No items yet' : items.length + ' items';",
  "  items.forEach(function (item) { var li = document.createElement('li'); li.textContent = item; document.getElementById('items').appendChild(li); });",
  "}).catch(function () { document.getElementById('list-state').textContent = 'Could not load items'; });",
  "</script></body></html>",
].join("");
const TODOS_PAGE = [
  "<!doctype html><html><head><title>Todos</title></head><body>",
  "<h1>Todos</h1><p id=\\"greeting\\"></p><p id=\\"count\\">Loading todos</p><ul id=\\"todos\\"></ul>",
  "<label>Name <input id=\\"todo-name\\"></label><button id=\\"add\\">Add</button>",
  "<label>Note <input id=\\"todo-note\\" oninput=\\"this.defaultValue = this.value\\"></label>",
  "<script>",
  "function load() { return fetch('/api/todos').then(function (r) { if (!r.ok) throw new Error('no backend'); return r.json(); }).then(function (todos) {",
  "  document.getElementById('count').textContent = todos.length + ' todos';",
  "  var list = document.getElementById('todos'); list.innerHTML = '';",
  "  todos.forEach(function (todo) { var li = document.createElement('li'); li.textContent = todo.title; list.appendChild(li); });",
  "}).catch(function () { document.getElementById('count').textContent = 'No backend'; }); }",
  "document.getElementById('add').onclick = function () { fetch('/api/todos', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: document.getElementById('todo-name').value }) }).then(load); };",
  "load();",
  "</script>",
  "<script type=\\"module\\">import { greeting } from '/src/greeting.ts'; document.getElementById('greeting').textContent = greeting;</script>",
  "</body></html>",
].join("");
const SHOP_PAGE = [
  "<!doctype html><html><head><title>Shop</title></head><body>",
  "<h1>Shop</h1><p id=\\"shop-count\\">Loading products</p><p id=\\"shop-names\\"></p><p id=\\"shop-price\\"></p><p id=\\"shop-me\\"></p>",
  "<script>",
  "fetch('/api/products', { headers: { authorization: 'Bearer secret-token-123' } }).then(function (r) { if (!r.ok) throw new Error('down'); return r.json(); }).then(function (products) {",
  "  document.getElementById('shop-count').textContent = products.length + ' products';",
  "  document.getElementById('shop-names').textContent = products.map(function (p) { return p.name; }).join(', ');",
  "}).catch(function () { document.getElementById('shop-count').textContent = 'Backend down'; });",
  "var xhr = new XMLHttpRequest(); xhr.open('GET', '/api/products/1'); xhr.onload = function () { if (xhr.status === 200) document.getElementById('shop-price').textContent = String(JSON.parse(xhr.responseText).price); }; xhr.send();",
  "fetch('/api/me').then(function (r) { return r.json(); }).then(function (me) { document.getElementById('shop-me').textContent = me.name; }).catch(function () {});",
  "</script></body></html>",
].join("");
const backendDown = () => require("node:fs").existsSync("backend-down");
const hits = {};
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/login") {
    res.writeHead(302, { "set-cookie": "session=signed-in; Path=/; SameSite=Lax; HttpOnly", location: "http://localhost:" + port + "/" });
    return res.end();
  }
  if (url.pathname === "/go-app") {
    res.writeHead(302, { location: "/app?from=go" });
    return res.end();
  }
  if (url.pathname === "/go-away") {
    res.writeHead(302, { location: "https://example.com/elsewhere" });
    return res.end();
  }
  if (url.pathname === "/oauth/start") {
    res.writeHead(302, { "set-cookie": "state=abc; Path=/; SameSite=None; Secure; HttpOnly", location: "/" });
    return res.end();
  }
  if (url.pathname === "/whoami") {
    if (url.searchParams.has("login") && !(req.headers.cookie ?? "").includes("session=")) {
      res.writeHead(302, { "set-cookie": "session=signed-in; Path=/; SameSite=Lax; HttpOnly", location: "/whoami" });
      return res.end();
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end("<!doctype html><html><head><title>Who</title></head><body><p id=\\"who\\">" + (req.headers.cookie ?? "nobody") + "</p><script>if (!document.cookie.includes('theme=')) { document.cookie = 'theme=dark; Path=/; SameSite=Lax'; cookieStore.set({ name: 'pref', value: 'wide', sameSite: 'lax' }).finally(() => location.reload()); }</script></body></html>");
  }
  if (url.pathname === "/token") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end("<!doctype html><html><head><title>Token</title></head><body><p id=\\"token\\"></p><p id=\\"heard\\">nothing</p><button id=\\"sign-in\\" onclick=\\"localStorage.setItem('token', 'signed-in-token')\\">Sign in</button><button id=\\"sign-out\\" onclick=\\"localStorage.removeItem('token')\\">Sign out</button><script>var show = function () { document.getElementById('token').textContent = localStorage.getItem('token') || 'signed out'; }; show(); addEventListener('storage', function (event) { document.getElementById('heard').textContent = event.key + '=' + event.newValue; show(); }); if (location.search.indexOf('login') !== -1 && !localStorage.getItem('token')) { localStorage.setItem('token', 'signed-in-token'); location.replace('/token'); }</script></body></html>");
  }
  if (url.pathname.endsWith("/__fake/info")) {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ argv: args, envPort: process.env.PORT ?? null, cwd: process.cwd(), pid: process.pid, host: req.headers.host ?? null, cookie: req.headers.cookie ?? null, origin: req.headers.origin ?? null, acceptEncoding: req.headers["accept-encoding"] ?? null }));
  }
  if (url.pathname === "/deny") {
    res.writeHead(200, { "content-type": "text/html", "x-frame-options": "DENY", "content-security-policy": "frame-ancestors 'none'; script-src 'self' 'nonce-fake123'" });
    return res.end("<html><head><title>Deny</title></head><body>deny</body></html>");
  }
  if (url.pathname === "/split") {
    res.writeHead(200, { "content-type": "text/html" });
    res.write("<!doctype html><html><he");
    return setTimeout(() => res.end("ad><title>Split</title></head><body>split</body></html>"), 50);
  }
  if (url.pathname === "/slow") {
    return setTimeout(() => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html><head><title>Slow</title></head><body><h1>Slow " + url.search + "</h1></body></html>");
    }, Number(url.searchParams.get("ms") || 1000));
  }
  if (url.pathname === "/__fake/hits") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(hits[url.searchParams.get("key")] || 0));
  }
  if (url.pathname === "/flaky") {
    const key = url.searchParams.get("key") || "";
    hits[key] = (hits[key] || 0) + 1;
    const ready = hits[key] > Number(url.searchParams.get("fails") || 1);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end("<!doctype html><html><head><title>Flaky</title></head><body><p id=\\"load\\">Load " + hits[key] + "</p><div id=\\"menu\\" role=\\"menu\\" hidden><div role=\\"menuitem\\">Settings</div></div>" + (ready ? "<button onclick=\\"document.getElementById('menu').hidden = false\\">Open menu</button>" : "") + "</body></html>");
  }
  if (url.pathname === "/__fake/slow.js") {
    return setTimeout(() => {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      res.end("document.documentElement.dataset.module = 'loaded';\\n");
    }, Number(url.searchParams.get("ms") || 1000));
  }
  if (url.pathname === "/modules") {
    const key = url.searchParams.get("key") || "";
    hits[key] = (hits[key] || 0) + 1;
    const ms = Number(url.searchParams.get("ms") || 2000);
    const reload = hits[key] <= Number(url.searchParams.get("reloads") || 0);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end([
      "<!doctype html><html><head><title>Modules</title><script type=\\"module\\" src=\\"/__fake/slow.js?ms=" + (hits[key] === 1 && reload ? 0 : ms) + "&n=" + hits[key] + "\\"></script></head>",
      "<body><p id=\\"load\\">Load " + hits[key] + "</p><div id=\\"menu\\" role=\\"menu\\" hidden><div role=\\"menuitem\\">Settings</div></div><button onclick=\\"document.getElementById('menu').hidden = false\\">Open menu</button>",
      reload ? "<script>addEventListener('load', function () { setTimeout(function () { location.reload(); }, 300); });</script>" : "",
      "</body></html>",
    ].join(""));
  }
  if (url.pathname === "/boot") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end([
      "<!doctype html><html><head><title>Booting</title></head><body><p id=\\"boot\\">Booting</p><div id=\\"menu\\" role=\\"menu\\" hidden><div role=\\"menuitem\\">Settings</div></div><script>",
      "var until = Date.now() + Number(new URLSearchParams(location.search).get('ms') || 7000);",
      "var tick = function () {",
      "  if (Date.now() < until) return fetch('/api/items?t=' + Date.now()).then(function () { setTimeout(tick, 150); });",
      "  var button = document.createElement('button'); button.textContent = 'Open menu'; button.onclick = function () { document.getElementById('menu').hidden = false; };",
      "  document.getElementById('boot').textContent = 'Booted'; document.body.appendChild(button);",
      "};",
      "tick();",
      "</script></body></html>",
    ].join(""));
  }
  if (url.pathname === "/mpa" || url.pathname === "/mpa/other") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end("<!doctype html><html><head><title>Pages</title></head><body><p id=\\"where\\">" + url.pathname + "</p><a href=\\"/mpa/other\\">Other</a> <a href=\\"/mpa\\">Home</a></body></html>");
  }
  if (url.pathname === "/restless") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end("<!doctype html><html><head><title>Restless</title></head><body style=\\"margin: 0\\"><p id=\\"bar\\">Moving</p><div id=\\"dot\\" style=\\"position: absolute; left: 0; top: 40px; width: 20px; height: 20px; background: #f00\\"></div><script>var x = 0; setInterval(function () { x = (x + 7) % 600; document.getElementById('dot').style.left = x + 'px'; }, 30);</script></body></html>");
  }
  if (url.pathname === "/lazy-sheet") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end([
      "<!doctype html><html><head><title>Lazy sheet</title></head><body style=\\"margin: 0\\"><button id=\\"open\\">Open sheet</button>",
      "<div id=\\"sheet\\" style=\\"visibility: hidden; position: absolute; left: 0; top: 40px; width: 100px; height: 100px; overflow: auto\\"><div style=\\"position: relative; height: 1000px\\"><img id=\\"scrolled\\" alt=\\"\\" loading=\\"lazy\\" src=\\"/logo.png?lazy-scrolled\\" width=\\"10\\" height=\\"10\\" style=\\"position: absolute; top: 600px\\"></div></div>",
      "<img id=\\"below\\" alt=\\"\\" loading=\\"lazy\\" src=\\"/logo.png?lazy-below\\" width=\\"10\\" height=\\"10\\" style=\\"position: absolute; left: 0; top: 900px\\"><script>",
      "document.getElementById('open').onclick = function () { var sheet = document.getElementById('sheet'); Promise.all([document.getElementById('scrolled').decode(), document.getElementById('below').decode()]).then(function () { sheet.className = 'on'; sheet.style.visibility = 'visible'; }); };",
      "</script></body></html>",
    ].join(""));
  }
  if (url.pathname === "/dials") {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end("<!doctype html><html><head><title>Dials</title></head><body><h1 id=\\"title\\">Tuned</h1><script>window.unframed?.dials(\\"Look\\", { accent: \\"#ff0000\\" }, function (v) { document.getElementById(\\"title\\").dataset.accent = v.accent; }, { accent: \\"The heading colour\\" });</script></body></html>");
  }
  if (url.pathname === "/dials-empty") {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end("<!doctype html><html><head><title>Dials</title></head><body><h1 id=\\"title\\">Tuned</h1><button id=\\"empty\\" onclick=\\"window.unframed?.dials('Look', {}, function () {})\\">Empty</button><script>window.unframed?.dials(\\"Look\\", { accent: \\"#ff0000\\" }, function () {});</script></body></html>");
  }
  if (url.pathname === "/dials-many") {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end("<!doctype html><html><head><title>Dials</title></head><body><h1 id=\\"title\\">Tokens</h1><script>var config = {}; for (var i = 1; i <= 30; i++) config[\\"token\\" + i] = i; window.unframed?.dials(\\"Tokens\\", config, function () {});</script></body></html>");
  }
  if (url.pathname === "/dials-leave") {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end("<!doctype html><html><head><title>Dials</title></head><body><h1 id=\\"title\\">Tuned</h1><button id=\\"leave\\" onclick=\\"window.look?.dispose(); history.pushState({}, '', '/elsewhere'); document.getElementById('title').textContent = 'Elsewhere'\\">Leave</button><script>window.look = window.unframed?.dials(\\"Look\\", { accent: \\"#ff0000\\" }, function (v) { document.getElementById(\\"title\\").dataset.accent = v.accent; });</script></body></html>");
  }
  if (url.pathname === "/corrupt") {
    res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
    return res.end("this is not gzip");
  }
  if (url.pathname === "/headless") {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end("<body>no head here</body>");
  }
  if (url.pathname === "/todos") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(TODOS_PAGE);
  }
  if (url.pathname === "/api/todos") {
    res.writeHead(404, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: "no backend" }));
  }
  if (url.pathname === "/src/greeting.ts") {
    res.writeHead(200, { "content-type": "text/javascript" });
    return res.end('export const greeting = "Real greeting";\\n');
  }
  if (url.pathname === "/page-text") {
    let text = "";
    try {
      text = require("node:fs").readFileSync("page.txt", "utf8");
    } catch {}
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end("<!doctype html><html><head><title>Page text</title></head><body><h1 id=\\"text\\">" + text.replace(/</g, "&lt;") + "</h1></body></html>");
  }
  if (url.pathname === "/webgl") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end([
      "<!doctype html><html><head><title>WebGL</title><style>body { margin: 0; background: rgb(255, 255, 255); } canvas.pill { display: block; width: 200px; height: 100px; border-radius: 50px; } canvas.idle { display: block; width: 100px; height: 50px; background: rgb(255, 0, 0); }</style></head>",
      "<body><canvas class=\\"pill\\" id=\\"gl\\" width=\\"200\\" height=\\"100\\" role=\\"img\\" aria-label=\\"Glow\\" data-kind=\\"glow\\"></canvas><canvas class=\\"idle\\" id=\\"idle\\" width=\\"100\\" height=\\"50\\"></canvas><script>",
      "document.getElementById('idle').getContext('webgl', { alpha: false });",
      "var gl = document.getElementById('gl').getContext('webgl', { alpha: false });",
      "var draw = function () { gl.clearColor(0, 0.5, 1, 1); gl.clear(gl.COLOR_BUFFER_BIT); requestAnimationFrame(draw); };",
      "requestAnimationFrame(draw);",
      "</script></body></html>",
    ].join(""));
  }
  if (url.pathname === "/ticking") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end("<!doctype html><html><head><title>Ticking</title></head><body><p id=\\"tick\\">Tick 0</p><script>var n = 0; setInterval(function () { n++; document.getElementById('tick').textContent = 'Tick ' + n; }, 400);</script></body></html>");
  }
  if (url.pathname === "/lossy") {
    var other = url.searchParams.get("assets") || "";
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end([
      "<!doctype html><html><head><title>Lossy</title><link rel=\\"stylesheet\\" href=\\"" + other + "/theme.css\\"></head><body style=\\"margin: 0\\"><p>Lossy</p><canvas id=\\"tainted\\" width=\\"40\\" height=\\"40\\"></canvas><script>",
      "var image = new Image(); image.onload = function () { document.getElementById('tainted').getContext('2d').drawImage(image, 0, 0); }; image.src = '" + other + "/dot.png';",
      "</script></body></html>",
    ].join(""));
  }
  if (url.pathname === "/sheet") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end("<!doctype html><html><head><title>Sheet</title><link rel=\\"stylesheet\\" href=\\"" + (url.searchParams.get("assets") || "") + "/theme.css\\"></head><body><p>Sheet</p></body></html>");
  }
  if (url.pathname === "/shadow-canvas") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end([
      "<!doctype html><html><head><title>Shadow</title></head><body style=\\"margin: 0\\"><x-counter id=\\"counter\\"></x-counter><canvas id=\\"paint\\" width=\\"40\\" height=\\"40\\"></canvas><button id=\\"bump\\">Bump</button><script>",
      "customElements.define('x-counter', class extends HTMLElement { constructor() { super(); this.count = 0; this.attachShadow({ mode: 'open' }).innerHTML = '<span id=\\"count\\">Count 0</span>'; } bump() { this.count++; this.shadowRoot.getElementById('count').textContent = 'Count ' + this.count; } });",
      "var paint = function (color) { var context = document.getElementById('paint').getContext('2d'); context.fillStyle = color; context.fillRect(0, 0, 40, 40); };",
      "paint('rgb(255, 0, 0)');",
      "document.getElementById('bump').onclick = function () { document.getElementById('counter').bump(); paint('rgb(0, 0, 255)'); };",
      "</script></body></html>",
    ].join(""));
  }
  if (url.pathname === "/motion") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end([
      "<!doctype html><html><head><title>Motion</title><style>",
      "@keyframes spin { to { transform: rotate(360deg); } } @keyframes fade { 0%, 100% { opacity: 0; } 50% { opacity: 1; } } @keyframes rise { from { opacity: 0; } to { opacity: 0.8; } }",
      "div { width: 40px; height: 40px; background: rgb(0, 0, 255); }",
      "#spinner { animation: spin 4s linear infinite; } #pulse { animation: fade 2s linear infinite; } #entrance { animation: rise 60s linear forwards; }",
      "</style></head><body><div id=\\"spinner\\"></div><div id=\\"pulse\\"></div><div id=\\"entrance\\"></div><script>",
      "document.getAnimations().forEach(function (animation) { if (animation.animationName === 'spin') { animation.pause(); animation.currentTime = 1000; } if (animation.animationName === 'fade') animation.currentTime = 0; });",
      "</script></body></html>",
    ].join(""));
  }
  if (url.pathname === "/logo.png") {
    res.writeHead(200, { "content-type": "image/png" });
    return res.end(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64"));
  }
  if (url.pathname === "/dialog") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end("<!doctype html><html><head><title>Dialog</title></head><body><h1>Dialog page</h1><button id=\\"ask\\" onclick=\\"document.getElementById('answer').textContent = String(confirm('Delete it?'))\\">Ask</button><p id=\\"answer\\"></p><p id=\\"early\\"></p><script>document.getElementById('early').textContent = String(confirm('Asked on load'));</script></body></html>");
  }
  if (url.pathname === "/nested-dialog") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end("<!doctype html><html><head><title>Nested dialog</title></head><body><h1>Nested dialog page</h1><iframe id=\\"inner\\" src=\\"/dialog\\" width=\\"600\\" height=\\"300\\"></iframe></body></html>");
  }
  if (url.pathname === "/huge") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end("<!doctype html><html><head><title>Huge</title></head><body><h1 id=\\"huge\\">Huge page</h1><script>document.getElementById('huge').setAttribute('data-filler', 'x'.repeat(52 * 1024 * 1024));</script></body></html>");
  }
  if (url.pathname === "/busy") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end([
      "<!doctype html><html><head><title>Busy</title><style>",
      ":root { --accent: rgb(59, 130, 246); } html { font-family: sans-serif; } body { margin: 0; background: rgb(248, 250, 252); }",
      ".bar { height: 10vh; background: var(--accent); color: white; display: flex; align-items: center; padding: 0 16px; }",
      ".card { margin: 12px; padding: 12px; border-radius: 8px; background: white; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2); }",
      ".spin { width: 24px; height: 24px; border: 3px solid rgb(204, 204, 204); border-top-color: var(--accent); border-radius: 50%; }",
      "@media (max-width: 500px) { .wide { display: none; } }",
      "</style></head><body><div class=\\"bar\\" id=\\"bar\\">Busy app " + url.search + "</div><div class=\\"card wide\\" id=\\"wide\\">Wide only</div>",
      "<div class=\\"card\\">Frame <span id=\\"tick\\">0</span></div><img id=\\"logo\\" src=\\"/logo.png\\" width=\\"32\\" height=\\"32\\" alt=\\"\\"><div class=\\"spin\\" id=\\"spin\\"></div>",
      "<script>var n = 0; var f = function () { n++; document.getElementById('tick').textContent = n; document.getElementById('spin').style.transform = 'rotate(' + (n * 6) + 'deg)'; var x = 0; for (var i = 0; i < 20000; i++) x += Math.sqrt(i); requestAnimationFrame(f); }; requestAnimationFrame(f);</script>",
      "</body></html>",
    ].join(""));
  }
  if (url.pathname === "/shop") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(SHOP_PAGE);
  }
  if (url.pathname.startsWith("/api/products") || url.pathname === "/api/me") {
    if (backendDown()) {
      res.writeHead(503, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "backend down" }));
    }
    const answer = url.pathname === "/api/products" ? [{ id: 1, name: "Lamp" }, { id: 2, name: "Chair" }] : url.pathname === "/api/products/1" ? { id: 1, name: "Lamp", price: 30 } : url.pathname === "/api/me" ? { name: "Ada", accessToken: "tok-ABC-999" } : undefined;
    if (answer === undefined) {
      res.writeHead(404, { "content-type": "application/json" });
      return res.end("{}");
    }
    res.writeHead(200, { "content-type": "application/json", "set-cookie": "session=sess-XYZ-777; Path=/", "x-auth-token": "hdr-QRS-555", "x-total-count": "2" });
    return res.end(JSON.stringify(answer));
  }
  if (url.pathname === "/hog") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end("<!doctype html><html><head><title>Hog</title></head><body><p id=\\"hog\\">Hog</p><script>var burn = function () { var end = performance.now() + 40; while (performance.now() < end) {} }; setInterval(burn, 0); var f = function () { burn(); requestAnimationFrame(f); }; requestAnimationFrame(f);</script></body></html>");
  }
  if (url.pathname === "/pulse") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end("<!doctype html><html><head><title>Pulse</title></head><body style=\\"margin: 0\\"><div id=\\"dot\\" style=\\"width: 40px; height: 40px; background: rgb(0, 0, 255)\\"></div><script>window.__gaps = []; var last = 0; var f = function (t) { if (last) window.__gaps.push(t - last); last = t; document.getElementById('dot').style.transform = 'translateX(' + (t / 5 % 200) + 'px)'; requestAnimationFrame(f); }; requestAnimationFrame(f);</script></body></html>");
  }
  if (url.pathname === "/api/items") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(["Apples", "Pears"]));
  }
  if (url.pathname.startsWith("/app")) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(APP_PAGE);
  }
  const html = "<!doctype html><html><head><title>Fake app</title></head><body><h1>Fake app</h1><p id=\\"path\\">" + url.pathname + "</p><p id=\\"search\\">" + url.search + "</p></body></html>";
  if (/gzip/.test(req.headers["accept-encoding"] || "")) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-encoding": "gzip" });
    return res.end(require("node:zlib").gzipSync(html));
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(html);
});
server.on("upgrade", (req, socket) => {
  if (req.url.split("?")[0] === "/ws" && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) {
    console.log("fake dev server: refused /ws, Origin " + req.headers.origin + " is not Host " + req.headers.host);
    return socket.end("HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\n\\r\\n");
  }
  const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + accept + "\\r\\n\\r\\n");
  const payload = Buffer.from("hello " + req.url + " from " + (req.headers.origin || "nowhere") + " at " + (req.headers.host || ""));
  socket.write(Buffer.concat([Buffer.from([0x81, payload.length]), payload]));
  socket.on("error", () => {});
});
const listen = () => server.listen(port, host, () => console.log("  ➜  Local:   http://localhost:" + server.address().port + "/"));
const awaited = () => (require("node:fs").existsSync(process.env.FAKE_DEV_AWAIT) ? listen() : setTimeout(awaited, 50));
setTimeout(process.env.FAKE_DEV_AWAIT ? awaited : listen, Number(process.env.FAKE_DEV_LISTEN_DELAY_MS || 0));
const linger = () => setTimeout(() => process.exit(0), Number(process.env.FAKE_DEV_LINGER_MS));
process.on("SIGTERM", () => (process.env.FAKE_DEV_DETACHED ? linger() : process.exit(0)));
if (process.env.FAKE_DEV_DETACHED) {
  const watch = setInterval(() => {
    try {
      process.kill(Number(process.env.FAKE_DEV_DETACHED), 0);
    } catch {
      clearInterval(watch);
      linger();
    }
  }, 200);
}
`;

export const makeRepo = async (name = "My App", files: Readonly<Record<string, string>> = {}) => {
  const root = join(await makeTempDir("unframed-repo-"), name);
  await mkdir(join(root, "src", "pages"), { recursive: true });
  await writeFile(join(root, "package.json"), '{ "name": "fake-app", "private": true, "scripts": { "dev": "node server.js", "postinstall": "node install.js" } }\n');
  await writeFile(join(root, "server.js"), FAKE_DEV_SERVER);
  await writeFile(join(root, "install.js"), 'require("node:fs").writeFileSync("installed.txt", "yes\\n");\n');
  await writeFile(join(root, ".gitignore"), ".env*\n!.env.example\nnode_modules/\npackage-lock.json\ninstalled.txt\n");
  await writeFile(join(root, "src", "pages", "index.html"), "<h1>Hello</h1>\n");
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  git(root, "init", "-q", "-b", "trunk");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  return realpath(root);
};

export const repoEngineEnv = async (env: Record<string, string | undefined> = {}) => {
  const dir = await makeTempDir("unframed-repo-shell-");
  const scripts = join(dir, "no-scripts");
  await mkdir(scripts);
  return { SHELL: await fakeShell(join(dir, "shell")), FAKE_SHELL_PATH: "", UNFRAMED_TEST_AGENT_SCRIPT: scripts, ...env };
};

export const screenShapesOf = async (rpc: TestRpcClient, project: string): Promise<any[]> =>
  ((await rpc.call("testCanvas.read", { project })).records as any[]).filter((record) => record.typeName === "shape" && record.type === "screen");

export const putScreen = async (rpc: TestRpcClient, project: string, id: string, instance: string, index: string) => {
  const [first] = await screenShapesOf(rpc, project);
  const shape = { ...first, id, index, x: first.x + 1400, props: { ...first.props, instance, route: "/" } };
  await rpc.call("testCanvas.apply", { project, change: { put: [shape], remove: [] }, origin: { kind: "server", id: "test" } });
  return shape;
};
