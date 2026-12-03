import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildWeb } from "../../../scripts/buildWeb.ts";
import { sweepTempDirs, warmCompileCache } from "../../engine/test/engineProcess.ts";

export default async function globalSetup() {
  await sweepTempDirs();
  const outDir = await mkdtemp(join(tmpdir(), "unframed-web-"));
  await Promise.all([buildWeb(join(outDir, "dist")), warmCompileCache()]);
  process.env.UNFRAMED_TEST_WEB_DIST = join(outDir, "dist");
  return async () => {
    await rm(outDir, { recursive: true, force: true });
  };
}
