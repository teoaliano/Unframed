import { join } from "node:path";
import { repoRoot, startEngine } from "../../../packages/engine/test/engineProcess.ts";
import { fakeTailscale } from "../../../packages/engine/test/nativeClient.ts";

const tailscale = await fakeTailscale({ name: "localhost" });
const engine = await startEngine({
  clientDist: undefined,
  dotenv: "NATIVE_ACCESS=on\nOPENROUTER_API_KEY=sk-or-v1-test-key-0000abcd\n",
  env: {
    UNFRAMED_TAILSCALE: tailscale.path,
    UNFRAMED_TEST_NATIVE_ANY_PORT: "1",
    UNFRAMED_TEST_CANVAS: "1",
    UNFRAMED_TEST_RENDERER: "no-chrome",
    UNFRAMED_TEST_AGENT_SCRIPT: join(repoRoot, "assets", "fixtures"),
    CLAUDE_PATH: "/nonexistent/unframed-test/claude",
    CODEX_PATH: "/nonexistent/unframed-test/codex",
    SHELL: "/bin/sh",
  },
});
const rpc = await engine.rpc();
const status = await rpc.call("native.status");
await rpc.close();
process.stdout.write(`${JSON.stringify({ apiPort: engine.port, appPort: status.appPort, previewPort: status.previewPort, dataDir: engine.dataDir })}\n`);

const stop = async () => {
  await engine.dispose();
  process.exit(0);
};
process.stdin.on("end", () => void stop());
process.stdin.on("close", () => void stop());
process.on("SIGTERM", () => void stop());
process.stdin.resume();
