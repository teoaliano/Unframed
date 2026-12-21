/**
 * When the engine's headless Chrome (spec 09) fails to start: whether to try again without
 * Chrome's sandbox, and how often to try and log while it keeps failing.
 */

/**
 * Whether a Chrome that failed to start with its sandbox should start again with
 * `--no-sandbox`: only on Linux, and only when Chrome said it had no usable sandbox (Ubuntu
 * 23.10+ blocks the user namespaces it needs unless an AppArmor profile allows them). Any
 * other failure keeps the sandbox on.
 */
export const retryWithoutSandbox = (launch: { readonly platform: string; readonly sandboxed: boolean; readonly chromeOutput: string }): boolean =>
  launch.platform === "linux" && launch.sandboxed && launch.chromeOutput.includes("No usable sandbox");

/** How long after a failed start the next start may be tried. */
export const CHROME_RETRY_MS = 30_000;

/**
 * A streak of failed starts. Every snapshot asks for the browser, so without this a broken
 * Chrome is started, and its error logged, dozens of times a second.
 */
export class ChromeLaunchFailures {
  private streak: { readonly error: string; readonly retryAt: number } | undefined;

  mayTry(now: number): boolean {
    return this.streak === undefined || now >= this.streak.retryAt;
  }

  /** Records a failed start and answers whether to log it: the first of a streak, or one whose error changed. */
  failed(error: string, now: number): boolean {
    const log = this.streak?.error !== error;
    this.streak = { error, retryAt: now + CHROME_RETRY_MS };
    return log;
  }

  succeeded(): void {
    this.streak = undefined;
  }
}
