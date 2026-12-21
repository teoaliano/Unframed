import { describe, expect, it } from "vitest";
import { startEngine } from "./harness.ts";

const slowStart = (ms: number) => `data:text/javascript,${encodeURIComponent(`await new Promise((resolve) => setTimeout(resolve, ${ms}));`)}`;

describe("the harness's engine start", () => {
  it("waits for an engine that takes longer than a test's own output waits to print its first line", { timeout: 120_000 }, async () => {
    const engine = await startEngine({ execArgv: ["--import", slowStart(17_000)] });
    expect(engine.port).toBeGreaterThan(0);
    await (await engine.rpc()).close();
  });
});
