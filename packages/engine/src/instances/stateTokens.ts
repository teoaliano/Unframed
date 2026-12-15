import { randomBytes } from "node:crypto";
import type { ScreenMock, ScreenSeed, ScreenStep } from "@unframed/contracts";

export interface ScreenStatePayload {
  readonly steps: ReadonlyArray<ScreenStep>;
  readonly mocks: ReadonlyArray<ScreenMock>;
  readonly seed?: ScreenSeed | undefined;
}

const TOKEN_TTL_MS = 60_000;

interface Held {
  readonly payload: ScreenStatePayload;
  readonly until: number;
}

export class StateTokens {
  private readonly pages = new Map<string, Held>();

  issue(payload: ScreenStatePayload): string {
    this.sweep();
    const token = randomBytes(16).toString("hex");
    this.pages.set(token, { payload, until: Date.now() + TOKEN_TTL_MS });
    return token;
  }

  peek(token: string): ScreenStatePayload | undefined {
    this.sweep();
    return this.pages.get(token)?.payload;
  }

  take(token: string): ScreenStatePayload | undefined {
    this.sweep();
    const held = this.pages.get(token);
    this.pages.delete(token);
    return held?.payload;
  }

  private sweep(): void {
    const now = Date.now();
    for (const [token, held] of this.pages) if (held.until < now) this.pages.delete(token);
  }
}
