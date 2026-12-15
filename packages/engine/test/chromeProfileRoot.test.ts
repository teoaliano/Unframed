import { existsSync } from "node:fs";
import { mkdir, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir, startEngine } from "./harness.ts";

const DEAD_PROFILE = "engine-999999-gone";

describe.skipIf(process.platform === "win32")("the headless Chrome temp root", () => {
  it("is refused when it is a link, and nothing behind the link is swept", async () => {
    const tmp = await makeTempDir("unframed-tmp-");
    const elsewhere = join(tmp, "elsewhere");
    await mkdir(join(elsewhere, DEAD_PROFILE), { recursive: true });
    await symlink(elsewhere, join(tmp, "unframed-headless-chrome"));
    const engine = await startEngine({ env: { TMPDIR: tmp } });
    await expect.poll(() => engine.stderr(), { timeout: 15_000 }).toContain("is a link or belongs to another user, so headless Chrome does not use it");
    expect(existsSync(join(elsewhere, DEAD_PROFILE))).toBe(true);
  });

  it("is kept to its owner alone, and a dead engine's profile in it is swept", async () => {
    const tmp = await makeTempDir("unframed-tmp-");
    const root = join(tmp, "unframed-headless-chrome");
    await mkdir(join(root, DEAD_PROFILE), { recursive: true, mode: 0o755 });
    await startEngine({ env: { TMPDIR: tmp } });
    await expect.poll(() => existsSync(join(root, DEAD_PROFILE)), { timeout: 15_000 }).toBe(false);
    expect((await stat(root)).mode & 0o777).toBe(0o700);
  });
});
