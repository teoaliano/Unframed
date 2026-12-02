import { warmCompileCache } from "./engineProcess.ts";

export default async function globalSetup() {
  await warmCompileCache();
}
