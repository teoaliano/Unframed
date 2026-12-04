import { NATIVE_APP_ORIGIN } from "@unframed/contracts";
import { describe, expect, it } from "vitest";
import {
  AGENT_DEFAULTS_KEY,
  allowedForNativeKey,
  allowedForNativePage,
  funnelExposes,
  hostCovered,
  nativeDeviceName,
  nativeGuard,
  nativePairingMessage,
  NATIVE_SUBSET,
  readTailscaleStatus,
} from "../src/index.ts";

describe("readTailscaleStatus", () => {
  it("reads the MagicDNS name without its trailing dot", () => {
    expect(readTailscaleStatus(JSON.stringify({ BackendState: "Running", Self: { DNSName: "Studio.tail1.ts.net." } }))).toEqual({ state: "ready", name: "studio.tail1.ts.net" });
  });

  it("is signed out unless the backend runs", () => {
    expect(readTailscaleStatus(JSON.stringify({ BackendState: "NeedsLogin", Self: { DNSName: "a.ts.net." } }))).toEqual({ state: "signed_out" });
    expect(readTailscaleStatus(JSON.stringify({ BackendState: "Running", Self: {} }))).toEqual({ state: "signed_out" });
  });

  it("is missing when the answer is not JSON", () => {
    expect(readTailscaleStatus("command not found")).toEqual({ state: "missing" });
  });
});

describe("funnelExposes", () => {
  it("is true only for an allowed port of this machine", () => {
    const text = JSON.stringify({ AllowFunnel: { "a.ts.net:8443": true, "a.ts.net:10000": true } });
    expect(funnelExposes(text, "a.ts.net", [443, 8443])).toBe(true);
    expect(funnelExposes(text, "a.ts.net", [443])).toBe(false);
    expect(funnelExposes("{}", "a.ts.net", [443])).toBe(false);
  });
});

describe("pairing a native device", () => {
  it("names the machine in the locked and expired messages", () => {
    expect(nativePairingMessage("locked", "box.ts.net")).toBe("This code is locked. Start pairing again on box.ts.net.");
    expect(nativePairingMessage("expired", "box.ts.net")).toBe("This code has expired. Start pairing again on box.ts.net.");
    expect(nativePairingMessage("wrong", "box.ts.net")).toBe("That code is not right.");
  });

  it("cleans the device name and falls back to its kind", () => {
    expect(nativeDeviceName("  My\u0007 iPad ", "ipad")).toBe("My iPad");
    expect(nativeDeviceName("", "iphone")).toBe("iPhone");
    expect(nativeDeviceName("x".repeat(100), "ipad")).toHaveLength(60);
  });
});

describe("nativeGuard", () => {
  it("wants the exact Host, and the app origin when there is one", () => {
    expect(nativeGuard({ host: "a.ts.net", machine: "a.ts.net" })).toEqual({ allowed: true });
    expect(nativeGuard({ host: "a.ts.net:443", machine: "a.ts.net" }).allowed).toBe(false);
    expect(nativeGuard({ host: "a.ts.net:8443", machine: "a.ts.net", httpsPort: 8443 })).toEqual({ allowed: true });
    expect(nativeGuard({ host: "a.ts.net", origin: NATIVE_APP_ORIGIN, machine: "a.ts.net" })).toEqual({ allowed: true });
    expect(nativeGuard({ host: "a.ts.net", origin: "https://a.ts.net", machine: "a.ts.net" }).allowed).toBe(false);
  });
});

describe("what a native device may call", () => {
  it("pins the native subset", () => {
    expect(NATIVE_SUBSET).toEqual([
      "server.health",
      "projects.list",
      "recipe.read",
      "providers.getStatuses",
      "orchestration.dispatchCommand",
      "orchestration.subscribeShell",
      "orchestration.subscribeThread",
      "attachments.createUploadUrl",
      "native.items",
      "native.setDials",
      "native.applyDialsText",
      "native.pairStart",
      "native.devices",
      "native.revoke",
    ]);
    expect(allowedForNativeKey("settings.get")).toBe(false);
  });

  it("lets a native key read the Mac's new-chat defaults and no other preference", () => {
    expect(allowedForNativeKey("preferences.get", { keys: [AGENT_DEFAULTS_KEY] })).toBe(true);
    expect(allowedForNativeKey("preferences.get", { keys: [AGENT_DEFAULTS_KEY, "project.tabs"] })).toBe(false);
    expect(allowedForNativeKey("preferences.get", {})).toBe(false);
    expect(allowedForNativeKey("preferences.get", { keys: [] })).toBe(false);
    expect(allowedForNativeKey("preferences.set", { key: AGENT_DEFAULTS_KEY, value: {} })).toBe(false);
  });

  it("refuses the Mac-only actions to the iPad page", () => {
    for (const method of ["files.reveal", "settings.pickFolder", "oauth.start"]) expect(allowedForNativePage(method)).toBe(false);
    for (const field of ["claudePath", "codexPath", "claudeConfigDir"]) expect(allowedForNativePage("settings.update", { [field]: "/x" })).toBe(false);
    expect(allowedForNativePage("settings.update", { imageModel: "a/b" })).toBe(true);
    expect(allowedForNativePage("native.pairStart")).toBe(true);
  });
});

describe("the licence guard", () => {
  it("covers app.unframed.design with the key's *.unframed.design rule", () => {
    expect(hostCovered(["*.unframed.design"], new URL(NATIVE_APP_ORIGIN).hostname)).toBe(true);
    expect(hostCovered(["unframed.design"], new URL(NATIVE_APP_ORIGIN).hostname)).toBe(false);
  });
});
