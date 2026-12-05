import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir, startEngine } from "./harness.ts";

const brand = (name = "Brand") => ({
  name,
  modes: ["light", "dark"],
  tokens: [{ path: "color/brand/primary", type: "color" as const, values: { light: "#1a73e8", dark: "#8ab4f8" } }],
});

const started = async () => {
  const engine = await startEngine({ env: { UNFRAMED_FEATURES: "kits-v2" } });
  return { engine, rpc: await engine.rpc(), kitsDir: join(engine.dataDir, "output", ".kits") };
};

describe("app-wide kits (kits v2, tasks 3 to 5)", () => {
  it("creates a kit as one file, lists it before the shipped kits, and bumps its version on each save", async () => {
    const { rpc, kitsDir } = await started();
    const { kit } = await rpc.call("kits.create", { name: "Brand", kit: brand() });
    expect(kit).toMatchObject({ format: 2, name: "Brand", version: 1, shipped: false, modes: ["light", "dark"] });
    expect(JSON.parse(await readFile(join(kitsDir, `${kit.id}.json`), "utf8"))).toMatchObject({ format: 2, id: kit.id, name: "Brand", version: 1 });

    const saved = await rpc.call("kits.save", { id: kit.id, kit: { ...brand("Brand"), guidance: "Calm." } });
    expect(saved.kit).toMatchObject({ version: 2, guidance: "Calm." });
    expect(JSON.parse(await readFile(join(kitsDir, `${kit.id}.json`), "utf8")).version).toBe(2);

    const { kits } = await rpc.call("kits.list");
    expect(kits[0]).toMatchObject({ id: kit.id, version: 2, shipped: false });
    expect(kits.slice(1).every((entry) => entry.shipped)).toBe(true);
    expect(kits.map((entry) => entry.name)).toContain("Stripe");
  });

  it("refuses an invalid kit and an unknown id", async () => {
    const { rpc } = await started();
    await expect(rpc.call("kits.create", { name: "  " })).rejects.toMatchObject({ code: "bad_request" });
    await expect(rpc.call("kits.save", { id: "nope", kit: brand() })).rejects.toMatchObject({ code: "not_found" });
  });

  it("lists shipped kits read-only, refuses writes to them, and duplicates one into an editable kit", async () => {
    const { rpc, kitsDir } = await started();
    const stripe = (await rpc.call("kits.list")).kits.find((entry) => entry.id === "kit-stripe")!;
    expect(stripe).toMatchObject({ shipped: true, name: "Stripe" });
    expect(stripe.tokens.length).toBeGreaterThan(0);
    await expect(rpc.call("kits.save", { id: "kit-stripe", kit: brand() })).rejects.toMatchObject({ code: "bad_request", message: "Shipped kits are read-only. Duplicate it to edit." });
    await expect(rpc.call("kits.remove", { id: "kit-stripe" })).rejects.toMatchObject({ code: "bad_request" });
    await expect(stat(join(kitsDir, "kit-stripe.json"))).rejects.toThrow();

    const { kit: copy } = await rpc.call("kits.duplicate", { id: "kit-stripe" });
    expect(copy).toMatchObject({ name: "Stripe copy", shipped: false, version: 1, tokens: stripe.tokens });
    expect(copy.id).not.toBe("kit-stripe");
    const again = await rpc.call("kits.save", { id: copy.id, kit: { name: "Stripe copy", modes: copy.modes, tokens: copy.tokens } });
    expect(again.kit.version).toBe(2);
  });

  it("holds one draft beside a kit, saves it as one version, and discards it", async () => {
    const { rpc, kitsDir } = await started();
    const { kit } = await rpc.call("kits.create", { name: "Brand", kit: brand() });
    const draft = { ...brand("Brand"), tokens: [...brand().tokens, { path: "radius/control", type: "dimension" as const, value: "6px" }] };

    const drafted = await rpc.call("kits.setDraft", { id: kit.id, kit: draft, source: "extraction" });
    expect(drafted.kit).toMatchObject({ version: 1, draft: { source: "extraction", tokens: draft.tokens } });
    expect(drafted.kit.tokens).toHaveLength(1);
    expect((await rpc.call("kits.list")).kits.find((entry) => entry.id === kit.id)?.draft?.tokens).toHaveLength(2);

    const saved = await rpc.call("kits.saveDraft", { id: kit.id });
    expect(saved.kit).toMatchObject({ version: 2, tokens: draft.tokens });
    expect(saved.kit.draft).toBeUndefined();
    await expect(stat(join(kitsDir, `${kit.id}.draft.json`))).rejects.toThrow();
    await expect(rpc.call("kits.saveDraft", { id: kit.id })).rejects.toMatchObject({ code: "bad_request" });

    await rpc.call("kits.setDraft", { id: kit.id, kit: brand("Other"), source: "agent" });
    const discarded = await rpc.call("kits.discardDraft", { id: kit.id });
    expect(discarded.kit).toMatchObject({ version: 2, name: "Brand" });
    expect(discarded.kit.draft).toBeUndefined();
  });

  it("keeps a draft across an engine restart", async () => {
    const dataDir = await makeTempDir();
    const engine = await startEngine({ dataDir, env: { UNFRAMED_FEATURES: "kits-v2" } });
    const rpc = await engine.rpc();
    const { kit } = await rpc.call("kits.create", { name: "Brand", kit: brand() });
    await rpc.call("kits.setDraft", { id: kit.id, kit: brand("Brand"), source: "agent" });
    await engine.dispose();
    const next = await startEngine({ dataDir, env: { UNFRAMED_FEATURES: "kits-v2" } });
    expect((await (await next.rpc()).call("kits.list")).kits.find((entry) => entry.id === kit.id)?.draft).toMatchObject({ source: "agent" });
  });
});
