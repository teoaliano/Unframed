import { sweepTempDirs, warmCompileCache } from "./engineProcess.ts";

export default async function globalSetup() {
  await sweepTempDirs();
  await warmCompileCache();
}
