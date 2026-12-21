import { describe, expect, it } from "vitest";
import { CHROME_RETRY_MS, ChromeLaunchFailures, retryWithoutSandbox } from "../../src/index.ts";

const NO_SANDBOX =
  "[1204/212355.448776:FATAL:content/browser/zygote_host/zygote_host_impl_linux.cc:144] No usable sandbox! If you are running on Ubuntu 23.10+ or another Linux distro that has disabled unprivileged user namespaces with AppArmor, see https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md.";

describe("starting Chrome again without its sandbox", () => {
  it("does when Chrome on Linux says it has no usable sandbox", () => {
    expect(retryWithoutSandbox({ platform: "linux", sandboxed: true, chromeOutput: NO_SANDBOX })).toBe(true);
  });

  it("does not for any other failure", () => {
    expect(retryWithoutSandbox({ platform: "linux", sandboxed: true, chromeOutput: "<html><head></head><body></body></html>" })).toBe(false);
    expect(retryWithoutSandbox({ platform: "linux", sandboxed: true, chromeOutput: "error while loading shared libraries: libnss3.so" })).toBe(false);
  });

  it("does not off Linux", () => {
    expect(retryWithoutSandbox({ platform: "darwin", sandboxed: true, chromeOutput: NO_SANDBOX })).toBe(false);
    expect(retryWithoutSandbox({ platform: "win32", sandboxed: true, chromeOutput: NO_SANDBOX })).toBe(false);
  });

  it("does not when Chrome already ran without it", () => {
    expect(retryWithoutSandbox({ platform: "linux", sandboxed: false, chromeOutput: NO_SANDBOX })).toBe(false);
  });
});

describe("a streak of failed Chrome starts", () => {
  it("logs the first failure, then waits before the next start", () => {
    const failures = new ChromeLaunchFailures();
    expect(failures.mayTry(0)).toBe(true);
    expect(failures.failed("Target closed", 1_000)).toBe(true);
    expect(failures.mayTry(1_001)).toBe(false);
    expect(failures.mayTry(1_000 + CHROME_RETRY_MS)).toBe(true);
  });

  it("does not log the same error again, but logs one that changed", () => {
    const failures = new ChromeLaunchFailures();
    failures.failed("Target closed", 0);
    expect(failures.failed("Target closed", CHROME_RETRY_MS)).toBe(false);
    expect(failures.failed("Timed out after 30000 ms", 2 * CHROME_RETRY_MS)).toBe(true);
  });

  it("ends on a successful start, so the next failure logs and Chrome may start at once", () => {
    const failures = new ChromeLaunchFailures();
    failures.failed("Target closed", 0);
    failures.succeeded();
    expect(failures.mayTry(1)).toBe(true);
    expect(failures.failed("Target closed", 1)).toBe(true);
  });
});
