export type TailscaleReading =
  | { readonly state: "missing" }
  | { readonly state: "signed_out" }
  | { readonly state: "ready"; readonly name: string };

export const readTailscaleStatus = (text: string): TailscaleReading => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { state: "missing" };
  }
  const status = parsed as { BackendState?: unknown; Self?: { DNSName?: unknown } } | null;
  if (status?.BackendState !== "Running") return { state: "signed_out" };
  const dnsName = typeof status.Self?.DNSName === "string" ? status.Self.DNSName.trim().toLowerCase().replace(/\.$/, "") : "";
  return dnsName === "" ? { state: "signed_out" } : { state: "ready", name: dnsName };
};

export const funnelExposes = (serveStatusText: string, name: string, httpsPorts: ReadonlyArray<number>): boolean => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serveStatusText);
  } catch {
    return false;
  }
  const allow = (parsed as { AllowFunnel?: unknown } | null)?.AllowFunnel;
  if (typeof allow !== "object" || allow === null) return false;
  const exposed = new Set(
    Object.entries(allow as Record<string, unknown>)
      .filter(([, on]) => on === true)
      .map(([hostPort]) => hostPort.toLowerCase()),
  );
  return httpsPorts.some((port) => exposed.has(`${name}:${port}`.toLowerCase()));
};

export const TAILSCALE_MISSING_LINE = "Tailscale isn't installed or isn't signed in on this machine.";

export const TAILSCALE_LINK = "https://tailscale.com/download";
