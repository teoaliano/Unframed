import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pageShape } from "./canvasRecords.ts";
import { APP_ORIGIN, appPortOf, MACHINE, nativeRequest, nativeRpc, pageSocket, pairNative, socketOutcome, startNativeEngine } from "./nativeClient.ts";

const PROJECT = "board";

const startWithPage = async () => {
  const { engine, tailscale } = await startNativeEngine({ env: { UNFRAMED_TEST_CANVAS: "1" } });
  const rpc = await engine.rpc();
  await rpc.call("projects.create", { name: PROJECT });
  const folder = join(engine.dataDir, "output", PROJECT);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "card.html"), '<!doctype html><script src="unframed-dials.js"></script><p>Card</p>');
  await rpc.call("testCanvas.apply", {
    project: PROJECT,
    change: { put: [pageShape("card", "1", { file: "card.html", title: "Card" })], remove: [] },
    origin: { kind: "server", id: "test" },
  });
  const appPort = await appPortOf(engine);
  const device = await pairNative(engine, appPort);
  const status = await rpc.call("native.status");
  const stream = (await nativeRpc(appPort, device.key)).subscribe("native.items", { project: PROJECT });
  const url = (await stream.next()).items[0]!.url!;
  await stream.close();
  return { engine, tailscale, previewPort: status.previewPort!, url, device };
};

const localPath = (url: string) => new URL(url).pathname;

describe("the device preview listener", () => {
  it("runs behind tailscale serve on 8443 and hands pages a signed preview URL", async () => {
    const { tailscale, previewPort, url } = await startWithPage();
    expect(await tailscale.calls()).toContainEqual(["serve", "--bg", "--https=8443", `http://127.0.0.1:${previewPort}`]);
    expect(url).toMatch(new RegExp(`^https://${MACHINE.replace(/\./g, "\\.")}:8443/t/[^/]+/p/board/card\\.html$`));
  });

  it("serves the page with the device parents in frame-ancestors and no network", async () => {
    const { previewPort, url } = await startWithPage();
    const page = await nativeRequest(previewPort, localPath(url), { host: `${MACHINE}:8443` });
    expect(page.status).toBe(200);
    expect(page.text).toContain("<p>Card</p>");
    const csp = String(page.headers["content-security-policy"]);
    expect(csp).toContain(`frame-ancestors https://${MACHINE} ${APP_ORIGIN}`);
    expect(csp).toContain("connect-src 'none'");
  });

  it("serves the page's relative files under the same token, with a bridge that accepts the device parents", async () => {
    const { previewPort, url } = await startWithPage();
    const bridge = await nativeRequest(previewPort, localPath(url).replace("card.html", "unframed-dials.js"), { host: `${MACHINE}:8443` });
    expect(bridge.status).toBe(200);
    expect(bridge.text).toContain(JSON.stringify([`https://${MACHINE}`, APP_ORIGIN]));
  });

  it("is read-only and checks the Host and the token on every request", async () => {
    const { engine, previewPort, url, device } = await startWithPage();
    const path = localPath(url);
    expect((await nativeRequest(previewPort, path, { host: `${MACHINE}:8443`, method: "POST", body: {} })).status).toBe(404);
    expect((await nativeRequest(previewPort, path, { host: MACHINE })).status).toBe(403);
    expect((await nativeRequest(previewPort, path.replace("/p/board/", "/p/other/"), { host: `${MACHINE}:8443` })).status).toBe(403);
    expect((await nativeRequest(previewPort, "/p/board/card.html", { host: `${MACHINE}:8443` })).status).toBe(404);
    await (await engine.rpc()).call("native.revoke", { id: device.deviceId });
    expect((await nativeRequest(previewPort, path, { host: `${MACHINE}:8443` })).status).toBe(403);
  });
});

describe("the iPhone host page", () => {
  it("is served by the device app listener, framing only the preview origin", async () => {
    const { engine } = await startWithPage();
    const page = await nativeRequest(await appPortOf(engine), "/native/host");
    expect(page.status).toBe(200);
    expect(page.text).toContain('<iframe id="preview"');
    expect(String(page.headers["content-security-policy"])).toContain(`frame-src https://${MACHINE}:8443;`);
  });
});

describe("native.previewBase", () => {
  it("hands the iPad page a signed preview base for a project, and the Mac none", async () => {
    const { engine, previewPort } = await startWithPage();
    const appPort = await appPortOf(engine);
    const ipad = await pairNative(engine, appPort, "ipad");
    const socket = pageSocket(appPort, ipad.key);
    expect((await socketOutcome(socket)).opened).toBe(true);
    const answer = new Promise<{ exit: { value: { base: string | null } } }>((resolve) => socket.on("message", (data) => resolve(JSON.parse(String(data)))));
    socket.send(JSON.stringify({ _tag: "Request", id: "1", tag: "native.previewBase", payload: { project: PROJECT }, headers: [] }));
    const { base } = (await answer).exit.value;
    socket.close();
    expect(base).toMatch(new RegExp(`^https://${MACHINE.replace(/\./g, "\\.")}:8443/t/[^/]+/p/board$`));
    const page = await nativeRequest(previewPort, `${new URL(base!).pathname}/card.html`, { host: `${MACHINE}:8443` });
    expect(page.status).toBe(200);
    expect((await (await engine.rpc()).call("native.previewBase", { project: PROJECT })).base).toBeNull();
  });
});
