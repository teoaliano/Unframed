import type { ScreenStep } from "@unframed/contracts";
import { NO_STATE_BRIDGE, screenUrl, STEP_TIMEOUT_MS, stateRoute, stepFailure, stepReason } from "@unframed/domain";
import { type HeadlessChrome, pageShot } from "../artifacts/headlessChrome.ts";

export interface ProofJob {
  readonly url: string;
  readonly w: number;
  readonly h: number;
  readonly steps: number;
}

export type Proof = { readonly ok: true; readonly png: Buffer } | { readonly ok: false; readonly step: number | undefined; readonly reason: string; readonly png: Buffer };

export type StateProver = (job: ProofJob) => Promise<Proof | undefined>;

const LOAD_TIMEOUT_MS = 20_000;
const SETTLE_MS = 300;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const chromeStateProver =
  (chrome: HeadlessChrome): StateProver =>
  (job) =>
    chrome.loadedPage({ url: job.url, w: job.w, h: job.h, scale: 1, timeoutMs: LOAD_TIMEOUT_MS }, async (page) => {
      const shot = () => pageShot(page);
      if ((await page.evaluate("window.__unframedScreenBridge === true")) !== true) return { ok: false, step: undefined, reason: NO_STATE_BRIDGE, png: await shot() };
      await page.waitForFunction("window.__unframedStateResult !== undefined", { timeout: job.steps * (STEP_TIMEOUT_MS + 1000) + LOAD_TIMEOUT_MS });
      const result = (await page.evaluate("window.__unframedStateResult")) as { ok?: boolean; step?: number; reason?: string };
      await sleep(SETTLE_MS);
      const png = await shot();
      return result.ok === true ? { ok: true, png } : { ok: false, step: typeof result.step === "number" ? result.step : undefined, reason: result.reason ?? "the step failed", png };
    });

export const proofUrl = (proxyPort: number, route: string, token: string | undefined): string => screenUrl(proxyPort, token === undefined ? route : stateRoute(route, token));

export const proofFailure = (proof: Extract<Proof, { ok: false }>, steps: ReadonlyArray<ScreenStep>): string => {
  return proof.step === undefined ? stepReason(proof.reason) : stepFailure(steps, proof.step, proof.reason);
};
