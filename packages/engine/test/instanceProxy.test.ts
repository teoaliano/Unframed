import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import { git, makeRepo, putScreen, repoEngineEnv } from "./gitRepos.ts";
import { rawRequest, startEngine } from "./harness.ts";

const TAG = '<script src="/__unframed/bridge.js"></script>';

const answers = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.setTimeout(500);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });

const eventually = async <T>(read: () => Promise<T>, accept: (value: T) => boolean, timeoutMs = 20_000): Promise<T> => {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out; last value: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

const liveInstance = async (env: Record<string, string> = {}) => {
  const root = await makeRepo();
  await writeFile(join(root, ".env.local"), "SECRET=shh\n");
  const engine = await startEngine({ env: await repoEngineEnv({ UNFRAMED_TEST_CANVAS: "1", ...env }) });
  const rpc = await engine.rpc();
  const added = await rpc.call("repositories.add", { path: root });
  const project = added.name;
  const id = added.instance.id;
  await eventually(
    () => rpc.call("instances.status", { project, id }),
    (instance) => instance.state === "stopped",
  );
  const live = await rpc.call("instances.start", { project, id });
  expect(live.state).toBe("live");
  return { engine, rpc, project, id, live, proxy: live.proxyPort!, upstream: live.upstreamPort! };
};

const at = (proxy: number) => ({ host: `127.0.0.1:${proxy}` });

const firstMessage = (proxy: number, path: string, headers: Record<string, string>) =>
  new Promise<string>((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${proxy}${path}`, { headers });
    socket.once("message", (data) => {
      resolve(String(data));
      socket.close();
    });
    socket.once("error", reject);
  });

describe("serving a live Instance through its proxy", () => {
  it("gives a live Instance a proxy on 127.0.0.1 that injects the bridge after <head>, keeps Host, and closes on stop", async () => {
    const { rpc, project, id, live, proxy, upstream } = await liveInstance();
    expect(proxy).toBeGreaterThan(0);
    expect(proxy).not.toBe(upstream);
    expect(await rpc.call("instances.status", { project, id })).toMatchObject({ state: "live", proxyPort: proxy, upstreamPort: upstream });
    expect(live.proxyPort).toBe(proxy);

    const page = await rawRequest(proxy, "/dashboard", { headers: { ...at(proxy), accept: "text/html" } });
    expect(page.status).toBe(200);
    expect(page.text).toBe(`<!doctype html><html><head>${TAG}<title>Fake app</title></head><body><h1>Fake app</h1><p id="path">/dashboard</p><p id="search"></p></body></html>`);

    const info = (await rawRequest(proxy, "/__fake/info", { headers: { ...at(proxy), accept: "text/html", "accept-encoding": "gzip" } })).json();
    expect(info.host).toBe(`127.0.0.1:${proxy}`);
    expect(info.acceptEncoding).toBe("identity");

    const bridge = await rawRequest(proxy, "/__unframed/bridge.js", { headers: at(proxy) });
    expect(bridge.status).toBe(200);
    expect(bridge.headers["content-type"]).toMatch(/javascript/);
    expect(bridge.text).toContain("unframed:screen:ready");
    expect(bridge.text).toContain("unframed:dials");
    expect(bridge.text).toContain("installEditBridge");
    expect(bridge.text).toContain("unframed:edit:pick");

    const stopped = await rpc.call("instances.stop", { project, id });
    expect(stopped).toMatchObject({ state: "stopped", proxyPort: null });
    expect(await answers(proxy)).toBe(false);
  });

  it("injects into a <head> split across chunks, unzips HTML that came encoded anyway, and leaves a page with no <head> alone", async () => {
    const { proxy } = await liveInstance();
    expect((await rawRequest(proxy, "/split", { headers: { ...at(proxy), accept: "text/html" } })).text).toBe(
      `<!doctype html><html><head>${TAG}<title>Split</title></head><body>split</body></html>`,
    );
    const zipped = await rawRequest(proxy, "/", { headers: { ...at(proxy), accept: "*/*", "accept-encoding": "gzip" } });
    expect(zipped.headers["content-encoding"]).toBeUndefined();
    expect(zipped.text).toContain(`<head>${TAG}<title>Fake app</title>`);
    expect((await rawRequest(proxy, "/headless", { headers: { ...at(proxy), accept: "text/html" } })).text).toBe("<body>no head here</body>");
  });

  it("ends a page whose compressed body is corrupt and keeps serving", async () => {
    const { proxy } = await liveInstance();
    await rawRequest(proxy, "/corrupt", { headers: { ...at(proxy), accept: "text/html" } }).catch(() => undefined);
    expect((await rawRequest(proxy, "/", { headers: { ...at(proxy), accept: "text/html" } })).text).toContain("<title>Fake app</title>");
  });

  it("keeps serving when the browser closes a page before the dev server answers it", async () => {
    const { proxy } = await liveInstance();
    await new Promise<void>((resolve) => {
      const request = http.get({ host: "127.0.0.1", port: proxy, path: "/slow?ms=300", headers: { ...at(proxy), accept: "text/html" } });
      request.on("error", () => resolve());
      setTimeout(() => {
        request.destroy();
        resolve();
      }, 50);
    });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect((await rawRequest(proxy, "/", { headers: { ...at(proxy), accept: "text/html" } })).text).toContain("<title>Fake app</title>");
  });

  it("swaps frame refusals for loopback-only frame-ancestors, keeps the rest of the CSP and puts its nonce on the bridge tag", async () => {
    const { proxy } = await liveInstance();
    const page = await rawRequest(proxy, "/deny", { headers: { ...at(proxy), accept: "text/html" } });
    expect(page.headers["x-frame-options"]).toBeUndefined();
    expect(page.headers["content-security-policy"]).toBe("script-src 'self' 'nonce-fake123'; frame-ancestors http://localhost:* http://127.0.0.1:*");
    expect(page.text).toBe('<html><head><script src="/__unframed/bridge.js" nonce="fake123"></script><title>Deny</title></head><body>deny</body></html>');
  });

  it("keeps a login on the proxy origin: the redirect is rewritten and the Lax cookie comes back", async () => {
    const { proxy } = await liveInstance();
    const login = await rawRequest(proxy, "/login", { headers: { ...at(proxy), accept: "text/html" } });
    expect(login.status).toBe(302);
    expect(login.headers.location).toBe(`http://127.0.0.1:${proxy}/`);
    expect(login.headers["set-cookie"]).toEqual(["session=signed-in; Path=/; HttpOnly; SameSite=None; Secure"]);
    const info = (await rawRequest(proxy, "/__fake/info", { headers: { ...at(proxy), cookie: "session=signed-in" } })).json();
    expect(info.cookie).toBe("session=signed-in");
  });

  it("withholds the app's Lax cookies from a subresource another site loads, sends them on a page it opens, and lets only this machine frame the page", { timeout: 30_000 }, async () => {
    const { proxy } = await liveInstance();
    await rawRequest(proxy, "/oauth/start", { headers: at(proxy) });
    const sent = async (headers: Record<string, string>) => (await rawRequest(proxy, "/__fake/info", { headers: { ...at(proxy), cookie: "session=signed-in; state=abc", "sec-fetch-site": "cross-site", ...headers } })).json().cookie;
    expect(await sent({ "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image" })).toBe("state=abc");
    expect(await sent({ "sec-fetch-mode": "cors", "sec-fetch-dest": "empty", origin: "https://evil.example" })).toBe("state=abc");
    expect(await sent({ "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" })).toBe("session=signed-in; state=abc");
    const page = await rawRequest(proxy, "/", { headers: { ...at(proxy), accept: "text/html" } });
    expect(page.headers["content-security-policy"]).toBe("frame-ancestors http://localhost:* http://127.0.0.1:*");
  });

  it("keeps the cookies the app set SameSite=None on a form_post from another site after the proxy restarts, in a file git does not see", { timeout: 30_000 }, async () => {
    const { rpc, project, id, live, proxy } = await liveInstance();
    const started = await rawRequest(proxy, "/oauth/start", { headers: at(proxy) });
    expect(started.headers["set-cookie"]).toEqual(["state=abc; Path=/; HttpOnly; SameSite=None; Secure"]);
    const callback = async (port: number) =>
      (
        await rawRequest(port, "/__fake/info", {
          method: "POST",
          body: "code=1",
          headers: { ...at(port), origin: "https://login.example", "sec-fetch-site": "cross-site", cookie: "session=signed-in; state=abc", "content-type": "application/x-www-form-urlencoded" },
        })
      ).json().cookie;
    expect(await callback(proxy)).toBe("state=abc");

    await rpc.call("instances.stop", { project, id });
    const again = await rpc.call("instances.start", { project, id });
    expect(again.state).toBe("live");
    expect(await callback(again.proxyPort!)).toBe("state=abc");
    expect(git(live.worktree, "status", "--porcelain")).toBe("");
    const gitDir = git(live.worktree, "rev-parse", "--absolute-git-dir").trim();
    expect(JSON.parse(await readFile(join(gitDir, "unframed-cross-site-cookies.json"), "utf8"))).toEqual(["state"]);
    expect(existsSync(join(live.worktree, ".unframed/cross-site-cookies.json"))).toBe(false);
    const commonDir = join(live.worktree, git(live.worktree, "rev-parse", "--git-common-dir").trim());
    expect(await readFile(join(commonDir, "info", "exclude"), "utf8").catch(() => "")).not.toContain("cross-site-cookies");
  });

  it("moves the cookie names saved in the worktree by an earlier version into the worktree's git directory", { timeout: 30_000 }, async () => {
    const { rpc, project, id, live } = await liveInstance();
    await rpc.call("instances.stop", { project, id });
    await mkdir(join(live.worktree, ".unframed"), { recursive: true });
    await writeFile(join(live.worktree, ".unframed/cross-site-cookies.json"), '["state"]\n');
    const again = await rpc.call("instances.start", { project, id });
    expect(again.state).toBe("live");
    const callback = await rawRequest(again.proxyPort!, "/__fake/info", {
      method: "POST",
      body: "code=1",
      headers: { ...at(again.proxyPort!), origin: "https://login.example", "sec-fetch-site": "cross-site", cookie: "session=signed-in; state=abc", "content-type": "application/x-www-form-urlencoded" },
    });
    expect(callback.json().cookie).toBe("state=abc");
    const gitDir = git(live.worktree, "rev-parse", "--absolute-git-dir").trim();
    expect(JSON.parse(await readFile(join(gitDir, "unframed-cross-site-cookies.json"), "utf8"))).toEqual(["state"]);
    expect(existsSync(join(live.worktree, ".unframed/cross-site-cookies.json"))).toBe(false);
  });

  it("leaves the cookie names saved by an earlier version in place when it cannot read them", { timeout: 30_000 }, async () => {
    const { rpc, project, id, live } = await liveInstance();
    await rpc.call("instances.stop", { project, id });
    const earlier = join(live.worktree, ".unframed/cross-site-cookies.json");
    await mkdir(dirname(earlier), { recursive: true });
    await writeFile(earlier, '["state"]\n');
    await chmod(earlier, 0o000);
    const again = await rpc.call("instances.start", { project, id });
    await chmod(earlier, 0o644);
    expect(again.state).toBe("live");
    expect(JSON.parse(await readFile(earlier, "utf8"))).toEqual(["state"]);
  });

  it("forwards WebSocket upgrades on every path with the query, Origin and Host both rewritten to the proxy on localhost", async () => {
    const { proxy } = await liveInstance();
    const origin = `http://127.0.0.1:${proxy}`;
    expect(await firstMessage(proxy, "/_next/webpack-hmr?page=%2F", { origin, ...at(proxy) })).toBe(`hello /_next/webpack-hmr?page=%2F from http://localhost:${proxy} at localhost:${proxy}`);
    expect(await firstMessage(proxy, "/?token=abc", { origin, ...at(proxy) })).toBe(`hello /?token=abc from http://localhost:${proxy} at localhost:${proxy}`);
    const page = (await rawRequest(proxy, "/__fake/info", { headers: { ...at(proxy), origin } })).json();
    expect(page).toMatchObject({ origin, host: `127.0.0.1:${proxy}` });
    const dev = (await rawRequest(proxy, "/_next/__fake/info?y=1", { headers: { ...at(proxy), origin } })).json();
    expect(dev).toMatchObject({ origin: `http://localhost:${proxy}`, host: `127.0.0.1:${proxy}` });
  });

  it("lets an app that checks Origin against Host on its WebSocket, as ComfyUI does, accept the Screen's own socket", async () => {
    const { proxy } = await liveInstance();
    for (const origin of [`http://127.0.0.1:${proxy}`, `http://localhost:${proxy}`]) {
      expect(await firstMessage(proxy, "/ws?clientId=1", { origin, host: new URL(origin).host })).toBe(`hello /ws?clientId=1 from http://localhost:${proxy} at localhost:${proxy}`);
    }
  });

  it("falls back to [::1] when the dev server listens only there", async () => {
    const { proxy } = await liveInstance({ FAKE_DEV_HOST: "::1" });
    const page = await rawRequest(proxy, "/", { headers: { ...at(proxy), accept: "text/html" } });
    expect(page.status).toBe(200);
    expect(page.text).toContain(TAG);
    expect(await firstMessage(proxy, "/ws", at(proxy))).toBe(`hello /ws from nowhere at 127.0.0.1:${proxy}`);
  });

  it("answers on [::1] at the same port, so a Screen on localhost reaches it whichever address the browser tries first", async () => {
    const { proxy } = await liveInstance();
    const status = await new Promise<number>((resolve, reject) => {
      http.get({ host: "::1", port: proxy, path: "/", headers: { host: `localhost:${proxy}`, accept: "text/html" } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      }).on("error", reject);
    });
    expect(status).toBe(200);
  });

  it("refuses a request addressed to a host that is not this machine", async () => {
    const { proxy } = await liveInstance();
    expect((await rawRequest(proxy, "/", { headers: { host: "evil.example" } })).status).toBe(403);
  });

  it("refuses a page on another origin, over HTTP and WebSocket, before its Origin is rewritten", async () => {
    const { proxy, engine } = await liveInstance();
    for (const origin of ["https://evil.example", `http://127.0.0.1:${engine.port}`]) {
      expect((await rawRequest(proxy, "/_next/__fake/info", { headers: { ...at(proxy), origin } })).status).toBe(403);
      await expect(firstMessage(proxy, "/_next/webpack-hmr", { origin, ...at(proxy) })).rejects.toThrow(/403/);
    }
  });

  it("gives each Screen a port of its own on the Instance's proxy, the same one each time and again after a restart, serving the same pages keyed to their origin and closing on stop", async () => {
    const { rpc, project, id, proxy } = await liveInstance();
    const portOf = (shape: string) => rpc.call("instances.screenPort", { project, instance: id, shape, holdsState: false });
    await putScreen(rpc, project, "shape:a", id, "a5");
    await putScreen(rpc, project, "shape:b", id, "a6");
    const [first, again, second] = await Promise.all([portOf("shape:a"), portOf("shape:a"), portOf("shape:b")]);
    expect(new Set([proxy, first.port, second.port]).size).toBe(3);
    expect(again.port).toBe(first.port);

    const page = await rawRequest(first.port, "/dashboard", { headers: { ...at(first.port), accept: "text/html" } });
    expect(page.status).toBe(200);
    expect(page.text).toContain(`<head>${TAG}<title>Fake app</title>`);
    expect(page.headers["origin-agent-cluster"]).toBe("?1");
    expect((await rawRequest(first.port, "/__fake/info", { headers: { ...at(first.port), accept: "text/html" } })).json().host).toBe(`127.0.0.1:${first.port}`);
    expect((await rawRequest(first.port, "/__unframed/bridge.js", { headers: at(first.port) })).headers["origin-agent-cluster"]).toBe("?1");
    const v6 = await new Promise<number>((resolve, reject) => {
      http.get({ host: "::1", port: second.port, path: "/", headers: { host: `localhost:${second.port}`, accept: "text/html" } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      }).on("error", reject);
    });
    expect(v6).toBe(200);

    expect((await rawRequest(first.port, "/", { headers: { host: "evil.example" } })).status).toBe(403);
    for (const origin of [`http://127.0.0.1:${second.port}`, `http://localhost:${proxy}`, "https://evil.example"]) {
      expect((await rawRequest(first.port, "/_next/__fake/info", { headers: { ...at(first.port), origin } })).status).toBe(403);
      await expect(firstMessage(first.port, "/_next/webpack-hmr", { origin, ...at(first.port) })).rejects.toThrow(/403/);
    }
    expect(await firstMessage(first.port, "/ws", { origin: `http://localhost:${first.port}`, host: `localhost:${first.port}` })).toBe(`hello /ws from http://localhost:${first.port} at localhost:${first.port}`);

    await rpc.call("instances.stop", { project, id });
    expect(await answers(first.port)).toBe(false);
    expect(await answers(second.port)).toBe(false);
    await expect(portOf("shape:a")).rejects.toMatchObject({ code: "conflict" });
    await rpc.call("instances.start", { project, id });
    expect((await portOf("shape:a")).port).toBe(first.port);
  });

  it("leaves the app's own requests to the app: a POST with Origin null reaches it with that Origin", async () => {
    const { proxy } = await liveInstance();
    const answer = await rawRequest(proxy, "/__fake/info", { method: "POST", body: "user=me", headers: { ...at(proxy), origin: "null", "content-type": "application/x-www-form-urlencoded" } });
    expect(answer.status).toBe(200);
    expect(answer.json().origin).toBe("null");
  });
});
