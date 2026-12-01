import { describe, expect, it } from "vitest";
import { placeableRoutes, restoreRoute, type CodeRoute } from "@unframed/domain";
import type { TLRecord } from "@tldraw/tlschema";
import { shownRoutes } from "../src/screens/placement.ts";

const screenAt = (route: string) => ({ typeName: "shape", type: "screen", id: "shape:played", props: { instance: "one", route, w: 1280, h: 800 } }) as unknown as TLRecord;
const home = { path: "/", params: [], group: "", name: "Home" } as unknown as CodeRoute;

describe("route placement", () => {
  it("counts a Screen whose route carries a restore id as showing its route", () => {
    const shown = shownRoutes([screenAt(restoreRoute("/", `s_${"a".repeat(32)}`))], "one");
    expect(shown.has("/")).toBe(true);
    expect(placeableRoutes([home], { shown }).place).toEqual([]);
  });
});
