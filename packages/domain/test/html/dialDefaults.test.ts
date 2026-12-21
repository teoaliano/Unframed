import { describe, expect, it } from "vitest";
import { applyDialDefaults } from "../../src/html/dialDefaults.ts";
import { changedDialValues, normaliseDials, withoutDialPaths } from "../../src/artifacts/dials.ts";

const page = (script: string) => `<!doctype html><html><head><script src="unframed-dials.js"></script></head><body><h1>Hi</h1>
<script>
${script}
</script></body></html>`;

const call = (config: string, rest = "function (v) {}") => page(`unframed.dials("Look", ${config}, ${rest});`);

const written = (html: string, values: Record<string, string | number | boolean>) => {
  const result = applyDialDefaults(html, values);
  if (!result.ok) throw new Error(result.refusal);
  return result;
};

describe("applyDialDefaults: values the person tuned become the call's defaults", () => {
  it("rewrites a number, a switch and a piece of text in place and keeps every other byte", () => {
    const html = call(`{ count: 3, loud: false, caption: 'Launch day' }`);
    const result = written(html, { count: 7, loud: true, caption: "Ship it" });
    expect(result.html).toBe(call(`{ count: 7, loud: true, caption: 'Ship it' }`));
    expect(result.written).toEqual(["count", "loud", "caption"]);
    expect(result.skipped).toEqual([]);
  });

  it("moves only the value of a range and keeps its bounds and step", () => {
    const result = written(call(`{ size: [12, 8, 40, 2] }`), { size: 20 });
    expect(result.html).toBe(call(`{ size: [20, 8, 40, 2] }`));
  });

  it("writes a negative number and a fraction without float noise", () => {
    const result = written(call(`{ x: [0, -100, 100], speed: [1, 0, 3] }`), { x: -40, speed: 0.1 + 0.2 });
    expect(result.html).toBe(call(`{ x: [-40, -100, 100], speed: [0.3, 0, 3] }`));
  });

  it("replaces a negative literal whole", () => {
    const result = written(call(`{ tilt: -5 }`), { tilt: 4 });
    expect(result.html).toBe(call(`{ tilt: 4 }`));
  });

  it("puts the chosen option of a dropdown first and keeps the others in their order", () => {
    const result = written(call(`{ style: ["Fan", "Stack", "Polaroid"] }`), { style: "Polaroid" });
    expect(result.html).toBe(call(`{ style: ["Polaroid", "Fan", "Stack"] }`));
  });

  it("writes a colour in the quotes the file uses", () => {
    const result = written(call(`{ accent: "#a78bfa" }`), { accent: "#112233" });
    expect(result.html).toBe(call(`{ accent: "#112233" }`));
  });

  it("follows a folder path", () => {
    const result = written(call(`{ scene: { speed: [1, 0.5, 2], title: "A" } }`), { "scene.speed": 1.5 });
    expect(result.html).toBe(call(`{ scene: { speed: [1.5, 0.5, 2], title: "A" } }`));
    expect(result.written).toEqual(["scene.speed"]);
  });

  it("writes into a config held in a variable of the same script", () => {
    const html = page(`const config = { size: [12, 8, 40] };\nunframed.dials("Look", config, function (v) {});`);
    const result = written(html, { size: 30 });
    expect(result.html).toBe(page(`const config = { size: [30, 8, 40] };\nunframed.dials("Look", config, function (v) {});`));
  });

  it("escapes text so it stays one string inside the script", () => {
    const result = written(call(`{ caption: "A" }`), { caption: `He said "hi"\n</script>` });
    expect(result.html).toBe(call(`{ caption: "He said \\"hi\\"\\n<\\/script>" }`));
    expect(normaliseDials({ caption: `He said "hi"\n</script>` }).ok).toBe(true);
  });

  it("writes into a motion's timeline built from its parameters", () => {
    const motion = page(
      `unframed.dials('Move', { fromX: [0, 0, 500], toX: [300, 0, 500], dur: [2, 0.5, 3] }, function (v) {\n  window.__timelines.main.clear();\n  window.__timelines.main.fromTo('#box', { x: v.fromX }, { x: v.toX, duration: v.dur }, 0);\n});`,
    );
    const result = written(motion, { toX: 420, dur: 1.25 });
    expect(result.html).toContain(`{ fromX: [0, 0, 500], toX: [420, 0, 500], dur: [1.25, 0.5, 3] }`);
    expect(result.html).toContain(`{ x: v.toX, duration: v.dur }`);
  });

  it("uses the last dials call when the file declares more than one", () => {
    const html = page(`unframed.dials("Old", { size: [1, 0, 9] }, function () {});\nunframed.dials("Look", { size: [2, 0, 9] }, function () {});`);
    const result = written(html, { size: 5 });
    expect(result.html).toContain(`unframed.dials("Old", { size: [1, 0, 9] }`);
    expect(result.html).toContain(`unframed.dials("Look", { size: [5, 0, 9] }`);
  });

  it("finds the call in a module script", () => {
    const html = `<!doctype html><html><body><script type="module">\nimport x from "./x.js";\nunframed.dials("Look", { size: [1, 0, 9] }, () => {});\n</script></body></html>`;
    expect(written(html, { size: 4 }).html).toContain(`{ size: [4, 0, 9] }`);
  });
});

describe("applyDialDefaults: what it leaves for the agent", () => {
  it("skips a value set by an expression and still writes the rest", () => {
    const html = page(`const base = 12;\nunframed.dials("Look", { size: [base, 8, 40], loud: false }, function () {});`);
    const result = written(html, { size: 20, loud: true });
    expect(result.written).toEqual(["loud"]);
    expect(result.skipped).toEqual([{ path: "size", reason: expect.stringMatching(/expression/) }]);
    expect(result.html).toContain(`{ size: [base, 8, 40], loud: true }`);
  });

  it("skips a key a later spread could override", () => {
    const result = written(call(`{ size: [1, 0, 9], ...extra }`), { size: 3 });
    expect(result.written).toEqual([]);
    expect(result.skipped[0]?.reason).toMatch(/spread/);
    expect(result.html).toBe(call(`{ size: [1, 0, 9], ...extra }`));
  });

  it("skips a parameter that is not written out in the call", () => {
    const result = written(call(`{ ...shared }`), { size: 3 });
    expect(result.skipped).toEqual([{ path: "size", reason: expect.stringMatching(/not written out/) }]);
  });

  it("skips text that would turn into a colour picker, and a colour that would turn into text", () => {
    const result = written(call(`{ caption: "Hello", accent: "#fff" }`), { caption: "#123456", accent: "red" });
    expect(result.written).toEqual([]);
    expect(result.skipped.map((entry) => entry.path)).toEqual(["caption", "accent"]);
  });

  it("skips a dropdown value that is not one of its options", () => {
    const result = written(call(`{ style: ["Fan", "Stack"] }`), { style: "Grid" });
    expect(result.skipped[0]?.reason).toMatch(/options/);
  });

  it("skips a value of the wrong kind", () => {
    const result = written(call(`{ loud: false }`), { loud: 3 });
    expect(result.skipped).toEqual([{ path: "loud", reason: expect.any(String) }]);
  });

  it("skips every value when a function declares its own variable of the config's name", () => {
    const html = page(`const config = { size: [12, 8, 40] };\nfunction other() { const config = { size: [7, 0, 10] }; return config; }\nunframed.dials("Look", config, function (v) {});`);
    const result = written(html, { size: 30 });
    expect(result.html).toBe(html);
    expect(result.written).toEqual([]);
    expect(result.skipped).toEqual([{ path: "size", reason: expect.any(String) }]);
  });

  it("skips every value when the script changes the config after declaring it", () => {
    for (const change of ["config.size = [20, 8, 40];", "Object.assign(config, { size: [20, 8, 40] });", "config = { size: [20, 8, 40] };"]) {
      const html = page(`let config = { size: [12, 8, 40] };\n${change}\nunframed.dials("Look", config, function (v) {});`);
      const result = written(html, { size: 30 });
      expect(result.html).toBe(html);
      expect(result.skipped).toEqual([{ path: "size", reason: expect.any(String) }]);
    }
  });

  it("still writes into a named config when other code only shares its property names", () => {
    const html = page(`const config = { size: [12, 8, 40] };\nconst other = { config: 1 };\nconsole.log(window.config, other.config);\nunframed.dials("Look", config, function (v) {});`);
    expect(written(html, { size: 30 }).written).toEqual(["size"]);
  });

  it("skips every value when the config comes from somewhere it cannot read", () => {
    const result = written(call(`makeConfig()`), { size: 3 });
    expect(result.skipped).toEqual([{ path: "size", reason: expect.stringMatching(/not written out/) }]);
  });

  it("skips every value, so the agent gets them, when it cannot find the dials call", () => {
    for (const html of [page(`console.log(1);`), page(`window.unframed.dials("Look", { size: [12, 8, 40] }, function (v) {});`)]) {
      expect(applyDialDefaults(html, { size: 3, gap: 4 })).toEqual({
        ok: true,
        html,
        written: [],
        skipped: [
          { path: "size", reason: expect.any(String) },
          { path: "gap", reason: expect.any(String) },
        ],
      });
    }
  });
});

describe("the values Apply sends and what stays on the shape", () => {
  const schema = (config: Record<string, unknown>) => {
    const normalised = normaliseDials(config);
    if (!normalised.ok) throw new Error(normalised.error);
    return normalised.schema;
  };

  it("sends each parameter that differs from its declared default, by path", () => {
    const declared = schema({ size: [12, 8, 40], scene: { title: "A", on: true }, style: ["Fan", "Stack"] });
    expect(changedDialValues(declared, { size: 12, scene: { title: "B", on: true }, style: "Stack" })).toEqual({ "scene.title": "B", style: "Stack" });
    expect(changedDialValues(declared, undefined)).toEqual({});
  });

  it("drops the written paths from the shape's values and any folder they leave empty", () => {
    expect(withoutDialPaths({ size: 20, scene: { title: "B" }, keep: 1 }, { size: 20, "scene.title": "B" })).toEqual({ keep: 1 });
    expect(withoutDialPaths({ scene: { title: "B", on: false } }, { "scene.title": "B" })).toEqual({ scene: { on: false } });
  });

  it("keeps a value the person moved on from while it was being written", () => {
    expect(withoutDialPaths({ size: 25, gap: 4 }, { size: 20, gap: 4 })).toEqual({ size: 25 });
  });
});
