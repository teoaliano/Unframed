import { describe, expect, it } from "vitest";
import { startEngine } from "./harness.ts";

describe("the harness's engine start", () => {
  it("waits for an engine that takes longer than a test's own output waits to print its first line", { timeout: 120_000 }, async () => {
    const engine = await startEngine({ execArgv: ["--import", `data:text/javascript,${encodeURIComponent("await new Promise((resolve) => setTimeout(resolve, 17000));")}`] });
    expect(engine.port).toBeGreaterThan(0);
    await (await engine.rpc()).close();
  });
});
