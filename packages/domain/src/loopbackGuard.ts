const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d+))?$/i;
const ORIGIN = /^(https?):\/\/([^/]*)$/i;

const portOf = (authority: string, fallback: number): number | undefined => {
  const host = LOOPBACK_HOST.exec(authority);
  return host === null ? undefined : host[1] === undefined ? fallback : Number(host[1]);
};

export const loopbackOriginPort = (origin: string): number | undefined => {
  const parts = ORIGIN.exec(origin);
  return parts === null ? undefined : portOf(parts[2]!, parts[1]!.toLowerCase() === "https" ? 443 : 80);
};

export const loopbackHostPort = (host: string): number | undefined => portOf(host, 80);

export const loopbackPagePort = (headers: { readonly origin?: string | undefined; readonly host?: string | undefined }): number | undefined => {
  const origin = headers.origin === undefined ? undefined : loopbackOriginPort(headers.origin);
  return origin !== undefined && headers.host !== undefined && loopbackHostPort(headers.host) === origin ? origin : undefined;
};

export const LOOPBACK_FRAME_ANCESTORS = "frame-ancestors http://localhost:* http://127.0.0.1:*";

export const SAME_MACHINE_ONLY = "Unframed answers only same-machine requests.";
export const LOCALHOST_ONLY = "Unframed answers only requests addressed to localhost.";
export const OWN_PAGES_ONLY = "Unframed answers only its own pages.";

export type GuardDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly status: 403; readonly error: string };

export const loopbackGuard = (headers: {
  readonly origin?: string | undefined;
  readonly host?: string | undefined;
}): GuardDecision => {
  const origin = headers.origin === undefined ? undefined : loopbackOriginPort(headers.origin);
  if (headers.origin !== undefined && origin === undefined) return { allowed: false, status: 403, error: SAME_MACHINE_ONLY };
  const host = headers.host === undefined ? undefined : loopbackHostPort(headers.host);
  if (host === undefined) return { allowed: false, status: 403, error: LOCALHOST_ONLY };
  if (origin !== undefined && origin !== host) return { allowed: false, status: 403, error: OWN_PAGES_ONLY };
  return { allowed: true };
};
