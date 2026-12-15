import { describe, expect, it } from "vitest";
import { restorePrefix, scriptJson, stateBlock } from "../src/index.ts";

const HOSTILE = { body: '</script><script>window.planted = 1</script><!--', note: "a < b" };

describe("JSON inside a script tag", () => {
  it("escapes every < so the value cannot close the script or open a comment, and still parses back to the same value", () => {
    const text = scriptJson(HOSTILE);
    expect(text).not.toContain("<");
    expect(JSON.parse(text)).toEqual(HOSTILE);
  });

  it("is the escape the state block and the restore prefix use", () => {
    expect(stateBlock(HOSTILE)).toBe(`<script type="application/json" id="__unframed_state">${scriptJson(HOSTILE)}</script>`);
    const page = { url: "/a", local: { note: HOSTILE.body }, session: {}, collections: {}, fields: [] };
    expect(restorePrefix({ ...page, cookies: {} })).toBe(`window.__unframedRestore = ${scriptJson(page)};\n`);
  });
});
