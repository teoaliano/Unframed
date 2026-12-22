import { isMintedRef, readRef } from "@unframed/domain";
import type { TLShape } from "tldraw";

export const nameOf = (shape: TLShape): string | undefined => {
  const ref = readRef(shape);
  return ref !== undefined && !isMintedRef(ref) ? ref : undefined;
};

export const waitingLabel = (shape: TLShape, kindWord: string): string => {
  const name = nameOf(shape);
  return name === undefined ? kindWord : `@${name}`;
};
