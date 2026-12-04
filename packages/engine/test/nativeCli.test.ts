import { spawn } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { newestEngineTag } from "../src/cli/update.ts";
import { makeTempDir, repoRoot } from "./harness.ts";
import { appPortOf, fakeTailscale, MACHINE, pairNative, startNativeEngine } from "./nativeClient.ts";

const cli = (dataDir: string, args: string[], input = "", env: Record<string, string> = {}): Promise<{ code: number | null; stdout: string; stderr: string }> =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [join(repoRoot, "packages/engine/src/cli.ts"), ...args], {
      env: { ...process.env, UNFRAMED_DATA_DIR: dataDir, UNFRAMED_TEST_LATEST_VERSION: "", PATH: "/nonexistent", ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.stdin.end(input);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });

describe("the unframed command", () => {
  it("says the engine is not running when it is not", async () => {
    const answer = await cli(await makeTempDir(), ["status"]);
    expect(answer.code).toBe(1);
    expect(answer.stderr).toContain("Unframed is not running. Start it with: systemctl --user start unframed");
  });

  it("status shows the version, address, key, sign-in, devices and a newer version", async () => {
    const { engine } = await startNativeEngine();
    await pairNative(engine, await appPortOf(engine));
    const answer = await cli(engine.dataDir, ["status"], "", { UNFRAMED_TEST_LATEST_VERSION: "99.0.0" });
    expect(answer.stderr).toBe("");
    expect(answer.stdout).toContain(`Address: https://${MACHINE}`);
    expect(answer.stdout).toContain("OpenRouter key: missing (run unframed setup)");
    expect(answer.stdout).toMatch(/Claude: /);
    expect(answer.stdout).toContain("Paired devices: 1");
    expect(answer.stdout).toContain("A newer version is out: 99.0.0. Update with: unframed update");
  });

  it("pair shows the machine, a six-digit code and a QR code", async () => {
    const { engine } = await startNativeEngine();
    await appPortOf(engine);
    const answer = await cli(engine.dataDir, ["pair"]);
    expect(answer.stdout).toContain(`Machine: ${MACHINE}`);
    expect(answer.stdout).toMatch(/Code: {4}\d{6}/);
    expect(answer.stdout.split("\n").length).toBeGreaterThan(10);
  });

  it("devices lists paired devices and removes one", async () => {
    const { engine } = await startNativeEngine();
    const { deviceId } = await pairNative(engine, await appPortOf(engine), "ipad", "Kitchen iPad");
    expect((await cli(engine.dataDir, ["devices"])).stdout).toContain(`${deviceId}  Kitchen iPad (iPad), never seen`);
    expect((await cli(engine.dataDir, ["devices", "remove", deviceId])).stdout).toContain("Removed.");
    expect((await cli(engine.dataDir, ["devices"])).stdout).toContain("No paired devices.");
  });

  it("setup saves the OpenRouter key through the engine and checks the agents and Tailscale", async () => {
    const { engine } = await startNativeEngine();
    await appPortOf(engine);
    const answer = await cli(engine.dataDir, ["setup"], "sk-or-v1-0123456789abcdef0123456789abcdef\n");
    expect(answer.stderr).toBe("");
    expect(answer.stdout).toContain("Key saved.");
    expect(answer.stdout).toMatch(/Codex: /);
    expect((await (await engine.rpc()).call("settings.get")).hasKey).toBe(true);
  });

  it("setup prints the operator command when the engine may not run tailscale serve", async () => {
    const { engine } = await startNativeEngine({ tailscale: await fakeTailscale({ serveFails: true }) });
    const answer = await cli(engine.dataDir, ["setup"], "\n");
    expect(answer.stdout).toContain("sudo tailscale set --operator=$USER");
  });

  it("prints the usage for an unknown command", async () => {
    const answer = await cli(await makeTempDir(), ["fly"]);
    expect(answer.code).toBe(1);
    expect(answer.stdout).toContain("unframed pair");
  });
});

describe("newestEngineTag", () => {
  it("picks the highest engine dist tag and ignores the rest", () => {
    expect(newestEngineTag(["v0.0.26", "engine-v0.9.0-dist", "engine-v0.10.1-dist", "engine-v0.10.0-dist", "engine-v1.0.0"])).toBe("0.10.1");
    expect(newestEngineTag(["v1"])).toBeUndefined();
  });
});
