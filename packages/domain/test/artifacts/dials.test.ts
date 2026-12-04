import { describe, expect, it } from "vitest";
import { assignDialValues, defaultDialValues, hiddenDials, mergeDialValues, normaliseDials, type DialSchema } from "../../src/index.ts";

const schemaOf = (config: unknown, descriptions?: unknown, conditions?: unknown): DialSchema => {
  const normalised = normaliseDials(config, descriptions, conditions);
  if (!normalised.ok) throw new Error(normalised.error);
  return normalised.schema;
};

describe("dial shorthand", () => {
  it.each([
    ["a number", 3, { kind: "number", value: 3 }, 3],
    ["a boolean", true, { kind: "boolean", value: true }, true],
    ["a three-digit hex colour", "#abc", { kind: "color", value: "#abc" }, { type: "color", default: "#abc" }],
    ["a six-digit hex colour", "#A78BFA", { kind: "color", value: "#A78BFA" }, { type: "color", default: "#A78BFA" }],
    ["an eight-digit hex colour", "#a78bfa80", { kind: "color", value: "#a78bfa80" }, { type: "color", default: "#a78bfa80" }],
    ["any other string", "Launch day", { kind: "text", value: "Launch day" }, { type: "text", default: "Launch day" }],
    ["a string that is almost a colour", "#abcd", { kind: "text", value: "#abcd" }, { type: "text", default: "#abcd" }],
    ["three numbers", [1, 0.5, 2], { kind: "range", value: 1, min: 0.5, max: 2 }, [1, 0.5, 2]],
    ["four numbers", [10, 0, 100, 5], { kind: "range", value: 10, min: 0, max: 100, step: 5 }, [10, 0, 100, 5]],
    ["a list of strings", ["stack", "grid"], { kind: "select", value: "stack", options: ["stack", "grid"] }, { type: "select", options: ["stack", "grid"], default: "stack" }],
  ])("reads %s", (_case, value, entry, dialkit) => {
    const normalised = normaliseDials({ key: value });
    expect(normalised).toEqual({ ok: true, schema: { key: entry }, dialkit: { key: dialkit } });
  });

  it("reads an object as a folder of its own parameters", () => {
    expect(normaliseDials({ scene: { speed: [1, 0.5, 2], title: "Hi" }, on: false })).toEqual({
      ok: true,
      schema: {
        scene: { kind: "folder", of: { speed: { kind: "range", value: 1, min: 0.5, max: 2 }, title: { kind: "text", value: "Hi" } } },
        on: { kind: "boolean", value: false },
      },
      dialkit: { scene: { speed: [1, 0.5, 2], title: { type: "text", default: "Hi" } }, on: false },
    });
  });
});

describe("dial descriptions", () => {
  it("gives a parameter the description its path names in the descriptions map, folders included", () => {
    expect(
      normaliseDials(
        { speed: [1, 0.5, 2], scene: { title: "Hi" }, accent: "#abc" },
        { speed: "How fast the intro plays", scene: "The opening scene", "scene.title": "The headline" },
      ),
    ).toEqual({
      ok: true,
      schema: {
        speed: { kind: "range", value: 1, min: 0.5, max: 2, description: "How fast the intro plays" },
        scene: { kind: "folder", description: "The opening scene", of: { title: { kind: "text", value: "Hi", description: "The headline" } } },
        accent: { kind: "color", value: "#abc" },
      },
      dialkit: { speed: [1, 0.5, 2], scene: { title: { type: "text", default: "Hi" } }, accent: { type: "color", default: "#abc" } },
    });
  });

  it("trims a description and ignores an empty one, a non-string one, a path no parameter has, and a map that is not an object", () => {
    expect(schemaOf({ a: 1, b: 2 }, { a: "  Size of the title  ", b: "  ", c: "nothing here", "a.b": "too deep" })).toEqual({
      a: { kind: "number", value: 1, description: "Size of the title" },
      b: { kind: "number", value: 2 },
    });
    expect(schemaOf({ a: 1 }, { a: 3 })).toEqual({ a: { kind: "number", value: 1 } });
    for (const map of [null, "a", ["a"], 4]) expect(schemaOf({ a: 1 }, map)).toEqual({ a: { kind: "number", value: 1 } });
  });

  it("reads an old artifact's folder holding value and description as a folder, as before", () => {
    const schema = schemaOf({ box: { value: 1, description: "Hi" } });
    expect(schema).toEqual({ box: { kind: "folder", of: { value: { kind: "number", value: 1 }, description: { kind: "text", value: "Hi" } } } });
    expect(mergeDialValues(schema, { box: { value: 4, description: "Saved" } })).toEqual({ box: { value: 4, description: "Saved" } });
  });

  it("leaves values, defaults and the merge untouched", () => {
    const schema = schemaOf({ speed: [1, 0.5, 2], scene: { title: "Hi" } }, { speed: "Speed", scene: "Scene" });
    expect(defaultDialValues(schema)).toEqual({ speed: 1, scene: { title: "Hi" } });
    expect(mergeDialValues(schema, { speed: 1.5, scene: { title: "Yo" } })).toEqual({ speed: 1.5, scene: { title: "Yo" } });
  });
});

describe("dial refusals", () => {
  it.each([
    ["null", null],
    ["an array", [1, 2, 3]],
    ["a string", "accent"],
    ["nothing", undefined],
  ])("refuses a config that is %s as not an object", (_case, config) => {
    expect(normaliseDials(config)).toEqual({ ok: false, error: "dials: the parameters must be an object" });
  });

  it.each([
    ["two numbers", { speed: [1, 2] }, "dials.speed"],
    ["five numbers", { speed: [1, 2, 3, 4, 5] }, "dials.speed"],
    ["an empty list", { mode: [] }, "dials.mode"],
    ["numbers and strings mixed", { mode: [1, "a", 3] }, "dials.mode"],
    ["a bad array in a nested folder", { scene: { move: { speed: [1, 2] } } }, "dials.scene.move.speed"],
  ])("names the path of %s", (_case, config, path) => {
    expect(normaliseDials(config)).toEqual({ ok: false, error: `${path}: an array must be [value, min, max] numbers or a list of strings` });
  });

  it.each([
    ["null", { accent: null }, "dials.accent"],
    ["a function", { apply: () => 1 }, "dials.apply"],
    ["not a finite number", { scale: Number.NaN }, "dials.scale"],
    ["inside a folder", { scene: { caption: undefined } }, "dials.scene.caption"],
  ])("refuses a value that is %s", (_case, config, path) => {
    expect(normaliseDials(config)).toEqual({ ok: false, error: `${path}: a parameter must be a number, a switch, text, a colour, a range or a list` });
  });

  it("stops at the first refusal", () => {
    expect(normaliseDials({ a: [1], b: null })).toEqual({ ok: false, error: "dials.a: an array must be [value, min, max] numbers or a list of strings" });
  });
});

describe("default values and the merge rule", () => {
  const schema = schemaOf({ accent: "#a78bfa", scale: [1, 0.5, 2], caption: "Tuned", on: true, mode: ["a", "b"], scene: { speed: 2, label: "x" } });

  it("defaults are each entry's value, folders as nested objects", () => {
    expect(defaultDialValues(schema)).toEqual({ accent: "#a78bfa", scale: 1, caption: "Tuned", on: true, mode: "a", scene: { speed: 2, label: "x" } });
  });

  it("takes a saved value of the same type, keeps the default for a missing one, drops a retyped one and unknown keys", () => {
    expect(mergeDialValues(schema, { accent: "#ff0000", scale: "big", on: false, mode: "b", gone: 5, scene: { speed: 3, label: 7, extra: 1 } })).toEqual({
      accent: "#ff0000",
      scale: 1,
      caption: "Tuned",
      on: false,
      mode: "b",
      scene: { speed: 3, label: "x" },
    });
  });

  it("gives the defaults for nothing saved, and for a folder saved as something else", () => {
    expect(mergeDialValues(schema, null)).toEqual(defaultDialValues(schema));
    expect(mergeDialValues(schema, { scene: "flat" }).scene).toEqual({ speed: 2, label: "x" });
  });

  it("a partial set keeps what it does not name, one level per folder", () => {
    const current = { accent: "#000000", scene: { speed: 2, label: "x" } };
    expect(assignDialValues(current, { scene: { speed: 4 } })).toEqual({ accent: "#000000", scene: { speed: 4, label: "x" } });
    expect(assignDialValues(current, "nothing")).toEqual(current);
  });
});

describe("contextual parameters", () => {
  const styles = { style: ["Polaroid", "Fan"], title: "Projects", polaroid: { count: [3, 1, 6], tape: false, tapeColor: "#ffffff" }, fan: { spread: [1, 0, 2] } };

  it("shows a folder named after an option of a dropdown beside it only while that option is picked", () => {
    const schema = schemaOf(styles);
    expect(schema.polaroid?.when).toEqual({ style: ["Polaroid"] });
    expect(schema.fan?.when).toEqual({ style: ["Fan"] });
    expect(hiddenDials(schema, null)).toEqual(["fan", "fan.spread"]);
    expect(hiddenDials(schema, { style: "Fan" })).toEqual(["polaroid", "polaroid.count", "polaroid.tape", "polaroid.tapeColor"]);
  });

  it("matches the folder to the option ignoring case, spaces and punctuation, and leaves a folder no option names alone", () => {
    const schema = schemaOf({ look: ["Dark mode", "Light"], darkMode: { glow: 1 }, extras: { grain: 1 } });
    expect(schema.darkMode?.when).toEqual({ look: ["Dark mode"] });
    expect(schema.extras?.when).toBeUndefined();
    expect(hiddenDials(schema, { look: "Light" })).toEqual(["darkMode", "darkMode.glow"]);
  });

  it("shows a parameter with a declared condition only while every parameter it names holds one of its values", () => {
    const schema = schemaOf(styles, undefined, { title: { style: ["Polaroid", "Fan"] }, "polaroid.tapeColor": { "polaroid.tape": true } });
    expect(schema.polaroid?.kind === "folder" && schema.polaroid.of.tapeColor?.when).toEqual({ "polaroid.tape": [true] });
    expect(hiddenDials(schema, null)).toEqual(["polaroid.tapeColor", "fan", "fan.spread"]);
    expect(hiddenDials(schema, { polaroid: { tape: true } })).toEqual(["fan", "fan.spread"]);
  });

  it("hides a parameter whose condition names a hidden one", () => {
    const schema = schemaOf({ on: false, glow: [1, 0, 2], tint: "#ffffff" }, undefined, { glow: { on: true }, tint: { glow: [1] } });
    expect(hiddenDials(schema, null)).toEqual(["glow", "tint"]);
    expect(hiddenDials(schema, { on: true })).toEqual([]);
  });

  it("lets a declared condition replace the folder convention", () => {
    const schema = schemaOf(styles, undefined, { fan: { title: "Fans" } });
    expect(schema.fan?.when).toEqual({ title: ["Fans"] });
    expect(hiddenDials(schema, { style: "Fan" })).toContain("fan");
  });

  it("ignores a condition on a missing path, on a folder, on itself or inside itself, with a value that is not plain, or that is not an object", () => {
    const schema = schemaOf(styles, undefined, {
      title: { missing: true, polaroid: true, title: "x" },
      polaroid: { "polaroid.tape": true },
      "fan.spread": { style: [null, {}] },
      style: "Fan",
    });
    expect(schema.title?.when).toBeUndefined();
    expect(schema.style?.when).toBeUndefined();
    expect(schema.polaroid?.when).toEqual({ style: ["Polaroid"] });
    expect(schema.fan?.kind === "folder" && schema.fan.of.spread?.when).toBeUndefined();
  });

  it("does not loop on conditions that name each other", () => {
    const schema = schemaOf({ a: true, b: true }, undefined, { a: { b: true }, b: { a: true } });
    expect(hiddenDials(schema, null)).toEqual([]);
    expect(hiddenDials(schema, { a: false })).toEqual(["b"]);
  });
});
