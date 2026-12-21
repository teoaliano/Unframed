import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import { APP_ORIGIN, appPortOf, fakeTailscale, MACHINE, nativeRequest, nativeRpc, pageSocket, pairNative, socketOutcome, startNativeEngine } from "./nativeClient.ts";

const waitFor = async (check: () => Promise<boolean>, ms = 5000): Promise<void> => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error("timed out");
};

describe("server.health for the native app", () => {
  it("reports the native API level, the machine's Tailscale name, its kind and that it has a desktop", async () => {
    const { engine } = await startNativeEngine();
    const health = await (await engine.rpc()).call("server.health");
    expect(health).toMatchObject({ apiLevel: 1, machine: MACHINE, kind: process.platform === "darwin" ? "mac" : "linux", desktop: true });
  });

  it("reports no desktop when the service says so", async () => {
    const { engine } = await startNativeEngine({ env: { UNFRAMED_NO_DESKTOP: "1" } });
    expect((await (await engine.rpc()).call("server.health")).desktop).toBe(false);
  });
});

describe("reading Tailscale", () => {
  it("says missing when there is no tailscale command", async () => {
    const { engine } = await startNativeEngine({ env: { UNFRAMED_TAILSCALE: "/nowhere/tailscale" } });
    expect(await (await engine.rpc()).call("native.status")).toMatchObject({ tailscale: "missing", machine: null, listening: false });
  });

  it("says signed out when Tailscale is not running", async () => {
    const { engine } = await startNativeEngine({ tailscale: await fakeTailscale({ backend: "NeedsLogin" }) });
    expect(await (await engine.rpc()).call("native.status")).toMatchObject({ tailscale: "signed_out", listening: false });
  });

  it("reads the machine's name when Tailscale is ready", async () => {
    const { engine } = await startNativeEngine();
    expect(await (await engine.rpc()).call("native.status")).toMatchObject({ tailscale: "ready", machine: MACHINE, listening: true });
  });
});

describe("the device app listener", () => {
  it("runs behind tailscale serve on 443 and stops serving when switched off", async () => {
    const { engine, tailscale } = await startNativeEngine();
    const port = await appPortOf(engine);
    expect(await tailscale.calls()).toContainEqual(["serve", "--bg", "--https=443", `http://127.0.0.1:${port}`]);
    await (await engine.rpc()).call("settings.update", { nativeAccess: "" });
    expect((await (await engine.rpc()).call("native.status")).listening).toBe(false);
    expect(await tailscale.calls()).toContainEqual(["serve", "--https=443", "off"]);
    await expect(nativeRequest(port, "/api/native/hello")).rejects.toThrow();
  });

  it("refuses to serve while Funnel exposes the device ports", async () => {
    const { engine, tailscale } = await startNativeEngine({ tailscale: await fakeTailscale({ funnel: [`${MACHINE}:443`] }) });
    expect(await (await engine.rpc()).call("native.status")).toMatchObject({ listening: false, funnel: true });
    expect((await tailscale.calls()).some((args) => args[0] === "serve" && args[1] === "--bg")).toBe(false);
  });

  it("closes when Funnel is turned on while it runs", async () => {
    const { engine, tailscale } = await startNativeEngine();
    await appPortOf(engine);
    await tailscale.set({ funnel: [`${MACHINE}:8443`] });
    await waitFor(async () => !(await (await engine.rpc()).call("native.status")).listening);
    expect(engine.stdout()).toContain("Tailscale Funnel exposes the device ports");
  });

  it("opens again once Tailscale signs back in, with no restart", async () => {
    const tailscale = await fakeTailscale({ backend: "NeedsLogin" });
    const { engine } = await startNativeEngine({ tailscale });
    expect((await (await engine.rpc()).call("native.status")).listening).toBe(false);
    await tailscale.set({});
    await waitFor(async () => (await (await engine.rpc()).call("native.status")).listening);
  });

  it("opens again once Funnel is turned off", async () => {
    const tailscale = await fakeTailscale({ funnel: [`${MACHINE}:443`] });
    const { engine } = await startNativeEngine({ tailscale });
    await tailscale.set({});
    await waitFor(async () => {
      const status = await (await engine.rpc()).call("native.status");
      return status.listening && !status.funnel;
    });
  });

  it("reports why tailscale serve refused", async () => {
    const { engine } = await startNativeEngine({ tailscale: await fakeTailscale({ serveFails: true }) });
    expect(await (await engine.rpc()).call("native.status")).toMatchObject({ listening: false, serveError: "Access denied: serve config denied" });
  });

  it("answers the open hello with the API level and machine", async () => {
    const { engine } = await startNativeEngine();
    const port = await appPortOf(engine);
    const hello = await nativeRequest(port, "/api/native/hello");
    expect(hello.status).toBe(200);
    expect(hello.json()).toEqual({ apiLevel: 1, machine: MACHINE, kind: process.platform === "darwin" ? "mac" : "linux" });
  });
});

describe("with nativeApp off", () => {
  it("refuses every native call and never runs tailscale serve", async () => {
    const { engine, tailscale } = await startNativeEngine({ features: "nodes" });
    const rpc = await engine.rpc();
    const off = { code: "unavailable", message: "The iPhone and iPad app is not available in this build." };
    await expect(rpc.call("native.status")).rejects.toMatchObject(off);
    await expect(rpc.call("native.pairStart")).rejects.toMatchObject(off);
    await expect(rpc.call("native.devices")).rejects.toMatchObject(off);
    await expect(rpc.call("native.revoke", { id: "x" })).rejects.toMatchObject(off);
    expect((await tailscale.calls()).filter((args) => args[0] === "serve")).toEqual([]);
  });
});

describe("pairing a device", () => {
  it("exchanges the code for a key and keeps only its fingerprint", async () => {
    const { engine } = await startNativeEngine();
    const port = await appPortOf(engine);
    const { key, deviceId } = await pairNative(engine, port, "iphone", "Matt's iPhone");
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    const stored = await readFile(join(engine.dataDir, "native-devices.json"), "utf8");
    expect(stored).not.toContain(key);
    expect((await (await engine.rpc()).call("native.devices")).devices).toEqual([
      expect.objectContaining({ id: deviceId, name: "Matt's iPhone", kind: "iphone", lastSeenAt: null }),
    ]);
  });

  it("answers the machine and expiry with the code", async () => {
    const { engine } = await startNativeEngine();
    await appPortOf(engine);
    const started = await (await engine.rpc()).call("native.pairStart");
    expect(started.code).toMatch(/^\d{6}$/);
    expect(started.machine).toBe(MACHINE);
    expect(Date.parse(started.expiresAt) - Date.now()).toBeGreaterThan(4 * 60 * 1000);
  });

  it("locks the code after five wrong tries", async () => {
    const { engine } = await startNativeEngine();
    const port = await appPortOf(engine);
    const started = await (await engine.rpc()).call("native.pairStart");
    const wrong = started.code === "000000" ? "111111" : "000000";
    for (let attempt = 0; attempt < 5; attempt++) {
      expect((await nativeRequest(port, "/api/native/pair", { body: { code: wrong, name: "x", kind: "iphone" } })).status).toBe(400);
    }
    const locked = await nativeRequest(port, "/api/native/pair", { body: { code: started.code, name: "x", kind: "iphone" } });
    expect(locked.status).toBe(400);
    expect(locked.json().error).toBe(`This code is locked. Start pairing again on ${MACHINE}.`);
  });

  it("refuses to start pairing while the listener is down", async () => {
    const { engine } = await startNativeEngine({ access: false });
    await expect((await engine.rpc()).call("native.pairStart")).rejects.toMatchObject({ code: "unavailable" });
  });
});

describe("every device request", () => {
  it("needs a paired key", async () => {
    const { engine } = await startNativeEngine();
    const port = await appPortOf(engine);
    expect((await nativeRequest(port, "/ws")).status).toBe(401);
    expect((await nativeRequest(port, "/ws", { key: "a".repeat(64) })).status).toBe(401);
  });

  it("needs the exact Host", async () => {
    const { engine } = await startNativeEngine();
    const port = await appPortOf(engine);
    const { key } = await pairNative(engine, port);
    const answer = await nativeRequest(port, "/api/native/hello", { key, host: `${MACHINE}:443` });
    expect(answer.status).toBe(403);
    expect((await nativeRequest(port, "/api/native/hello", { host: "evil.example" })).status).toBe(403);
  });

  it("refuses a web origin other than the app's", async () => {
    const { engine } = await startNativeEngine();
    const port = await appPortOf(engine);
    const { key } = await pairNative(engine, port);
    expect((await nativeRequest(port, "/api/native/hello", { key, origin: "https://evil.example" })).status).toBe(403);
    expect((await nativeRequest(port, "/api/native/hello", { key, origin: APP_ORIGIN })).status).toBe(200);
  });
});

describe("the RPC socket on the device listener", () => {
  it("accepts the key as a subprotocol from the app origin and echoes it", async () => {
    const { engine } = await startNativeEngine();
    const port = await appPortOf(engine);
    const { key } = await pairNative(engine, port, "ipad");
    const outcome = await socketOutcome(pageSocket(port, key));
    expect(outcome).toMatchObject({ opened: true, protocol: `unframed-key.${key}` });
  });

  it("refuses the subprotocol key from any other origin", async () => {
    const { engine } = await startNativeEngine();
    const port = await appPortOf(engine);
    const { key } = await pairNative(engine, port, "ipad");
    expect(await socketOutcome(pageSocket(port, key, { origin: `https://${MACHINE}` }))).toMatchObject({ opened: false, status: 403 });
  });
});

describe("the device list", () => {
  it("removes a device and closes its open sockets at once", async () => {
    const { engine } = await startNativeEngine();
    const port = await appPortOf(engine);
    const { key, deviceId } = await pairNative(engine, port);
    const socket = pageSocket(port, key);
    expect((await socketOutcome(socket)).opened).toBe(true);
    const closed = new Promise<number>((resolve) => socket.once("close", (code) => resolve(code)));
    await (await engine.rpc()).call("native.revoke", { id: deviceId });
    expect(await closed).toBe(1008);
    expect((await (await engine.rpc()).call("native.devices")).devices).toEqual([]);
    expect((await nativeRequest(port, "/ws", { key })).status).toBe(401);
  });

  it("answers not_found for a device that is gone", async () => {
    const { engine } = await startNativeEngine();
    await appPortOf(engine);
    await expect((await engine.rpc()).call("native.revoke", { id: "nobody" })).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("what a device may call", () => {
  it("lets a native key call only the native subset", async () => {
    const { engine } = await startNativeEngine();
    const port = await appPortOf(engine);
    const { key } = await pairNative(engine, port);
    const rpc = await nativeRpc(port, key);
    expect((await rpc.call("server.health")).client).toBe("device");
    expect(await rpc.call("projects.list")).toHaveProperty("projects");
    await expect(rpc.call("settings.get")).rejects.toMatchObject({ code: "mac_only" });
    await expect(rpc.call("files.reveal", { project: "p", fileNames: [] })).rejects.toMatchObject({ code: "mac_only" });
  });
});

describe("the native wire format", () => {
  it("answers an Effect RPC request frame with an Exit frame, and a Ping with a Pong", async () => {
    const { engine } = await startNativeEngine();
    const port = await appPortOf(engine);
    const { key } = await pairNative(engine, port);
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { host: MACHINE, "x-unframed-key": key } });
    await new Promise((done) => socket.once("open", done));
    const frames: unknown[] = [];
    socket.on("message", (data) => frames.push(JSON.parse(String(data))));
    socket.send(JSON.stringify({ _tag: "Request", id: "7", tag: "projects.list", payload: null, headers: [] }));
    socket.send(JSON.stringify({ _tag: "Ping" }));
    await waitFor(async () => frames.length >= 2);
    expect(frames).toContainEqual({ _tag: "Exit", requestId: "7", exit: { _tag: "Success", value: { projects: expect.any(Array), kinds: expect.any(Object) } } });
    expect(frames).toContainEqual({ _tag: "Pong" });
    socket.close();
  });
});
