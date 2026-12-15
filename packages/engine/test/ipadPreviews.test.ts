import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { deviceRequest, deviceRpc, ipadPortOf, readAuthority, startIpadEngine, TEST_NAME } from "./ipadClient.ts";

const PROJECT = "board";
const IPAD_AGENT = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15";

const pairedWithPage = async () => {
  const engine = await startIpadEngine();
  const rpc = await engine.rpc();
  await rpc.call("projects.create", { name: PROJECT });
  const folder = join(engine.dataDir, "output", PROJECT);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "card.html"), '<!doctype html><script src="unframed-dials.js"></script><p>Card</p>');
  const port = await ipadPortOf(engine);
  const ca = await readAuthority(engine.dataDir);
  const started = await rpc.call("ipad.pairStart");
  const answer = await deviceRequest(port, ca, "/api/ipad/pair", {
    method: "POST",
    body: `code=${started.code}`,
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": IPAD_AGENT },
  });
  const token = /unframed_device=([0-9a-f]+)/.exec(answer.headers["set-cookie"]?.[0] ?? "")?.[1] ?? "";
  const { base } = await (await deviceRpc(port, ca, token)).call("native.previewBase", { project: PROJECT });
  return { engine, port, ca, base };
};

const previewOf = (base: string) => {
  const url = new URL(base);
  return { port: Number(url.port), path: url.pathname };
};

describe("live previews for Safari iPad access", () => {
  it("hands a paired Safari iPad a signed preview base on a second port of the same local name", async () => {
    const { port, base } = await pairedWithPage();
    expect(base).toMatch(new RegExp(`^https://${TEST_NAME}:\\d+/t/[^/]+/p/${PROJECT}$`));
    expect(previewOf(base!).port).not.toBe(port);
  });

  it("serves the page with only the iPad canvas as a parent, and a bridge that accepts it", async () => {
    const { port, ca, base } = await pairedWithPage();
    const preview = previewOf(base!);
    const host = `${TEST_NAME}:${preview.port}`;
    const page = await deviceRequest(preview.port, ca, `${preview.path}/card.html`, { host });
    expect(page.status).toBe(200);
    expect(page.text).toContain("<p>Card</p>");
    const csp = String(page.headers["content-security-policy"]);
    expect(csp.endsWith(`frame-ancestors https://${TEST_NAME}:${port}`)).toBe(true);
    expect(csp).toContain("connect-src 'none'");
    const bridge = await deviceRequest(preview.port, ca, `${preview.path}/unframed-dials.js`, { host });
    expect(bridge.text).toContain(JSON.stringify([`https://${TEST_NAME}:${port}`]));
  });

  it("checks the Host and the token on every request, and is read-only", async () => {
    const { ca, base } = await pairedWithPage();
    const preview = previewOf(base!);
    const host = `${TEST_NAME}:${preview.port}`;
    const path = `${preview.path}/card.html`;
    expect((await deviceRequest(preview.port, ca, path, { host: `${TEST_NAME}:1` })).status).toBe(403);
    expect((await deviceRequest(preview.port, ca, path.replace(`/p/${PROJECT}/`, "/p/other/"), { host })).status).toBe(403);
    expect((await deviceRequest(preview.port, ca, `/p/${PROJECT}/card.html`, { host })).status).toBe(404);
    expect((await deviceRequest(preview.port, ca, path, { host, method: "POST", body: "{}" })).status).toBe(404);
  });

  it("stops serving a device's links once it is removed", async () => {
    const { engine, ca, base } = await pairedWithPage();
    const preview = previewOf(base!);
    const rpc = await engine.rpc();
    const {
      devices: [device],
    } = await rpc.call("ipad.devices");
    await rpc.call("ipad.revoke", { id: device!.id });
    expect((await deviceRequest(preview.port, ca, `${preview.path}/card.html`, { host: `${TEST_NAME}:${preview.port}` })).status).toBe(403);
  });
});
