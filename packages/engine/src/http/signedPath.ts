import { createHmac, timingSafeEqual } from "node:crypto";

const signature = (secret: string, path: string, expires: number): string =>
  createHmac("sha256", secret).update(`${path}\n${expires}`).digest("base64url");

export const signPathFor = (id: string, secret: string, path: string, ttlMs: number, now: number): string => {
  const expires = now + ttlMs;
  return `${id}.${expires}.${signature(secret, path, expires)}`;
};

export const verifySignedPath = (
  path: string,
  token: string,
  secretOf: (id: string) => string | undefined,
  now: number,
): { id: string } | undefined => {
  const [id, expiresText, given] = token.split(".");
  if (id === undefined || expiresText === undefined || given === undefined || !/^\d+$/.test(expiresText)) return undefined;
  const expires = Number(expiresText);
  if (expires <= now) return undefined;
  const secret = secretOf(id);
  if (secret === undefined) return undefined;
  const expected = Buffer.from(signature(secret, path, expires));
  const actual = Buffer.from(given);
  return expected.length === actual.length && timingSafeEqual(expected, actual) ? { id } : undefined;
};
