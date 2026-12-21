import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startEngine } from "./harness.ts";

describe("RPC socket", () => {
  it("answers server.health at /ws with ok and the settings snapshot", async () => {
    const engine = await startEngine();
    const rpc = await engine.rpc();
    const health = await rpc.call("server.health");
    expect(health).toEqual({
      ok: true,
      features: ["nodes", "element-editing", "repositories", "activity-log", "native-app"],
      apiLevel: 1,
      machine: expect.any(String),
      kind: process.platform === "darwin" ? "mac" : "linux",
      desktop: true,
      hasKey: false,
      keyHint: "",
      imageModel: "openai/gpt-image-2",
      textModel: "google/gemini-3.5-flash-lite",
      videoModel: "bytedance/seedance-2.0",
      hasVercelKey: false,
      vercelKeyHint: "",
      vercelImageModel: "bfl/flux-kontext-pro",
      vercelTextModel: "google/gemini-3.5-flash-lite",
      hasElevenLabsKey: false,
      elevenLabsKeyHint: "",
      audioModel: "eleven_v4",
      outputDir: join(engine.dataDir, "output"),
      claudePath: "",
      codexPath: "",
      claudeConfigDir: "",
      previewPort: engine.previewPort,
      ipadAccess: false,
      ipadPort: 18790,
      nativeAccess: false,
      client: "mac",
    });
    expect(await rpc.call("settings.get")).toEqual({
      ...health,
      ok: undefined,
      client: undefined,
      features: undefined,
      apiLevel: undefined,
      machine: undefined,
      kind: undefined,
      desktop: undefined,
    });
  });

  it("serves several sockets at once", async () => {
    const engine = await startEngine();
    const [a, b] = await Promise.all([engine.rpc(), engine.rpc()]);
    const [ha, hb] = await Promise.all([a.call("server.health"), b.call("server.health")]);
    expect(ha.ok).toBe(true);
    expect(hb).toEqual(ha);
  });
});
