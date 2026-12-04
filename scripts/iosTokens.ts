import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { repoRoot } from "./buildWeb.ts";

type Variable = { collection: string; name: string; type: string; light: string; dark: string };

const source = join(repoRoot, "packages/web/src/theme/variables.tsv");
const tokensFile = join(repoRoot, "apps/ios/Sources/UnframedUI/Design/Tokens.swift");
const accentFile = join(repoRoot, "apps/ios/App/Assets.xcassets/AccentColor.colorset/Contents.json");
const ACCENT = "action/highlight";

const variables: Variable[] = readFileSync(source, "utf8")
  .trim()
  .split("\n")
  .filter((line) => line && !line.startsWith("collection\t"))
  .map((line) => {
    const [collection, name, type, light, dark] = line.split("\t");
    return { collection, name, type, light, dark: dark || light } as Variable;
  });
const byName = new Map(variables.map((v) => [v.name, v]));

const resolve = (value: string, mode: "light" | "dark", seen: string[] = []): string => {
  if (!(value.startsWith("{") && value.endsWith("}"))) return value;
  const name = value.slice(1, -1);
  const found = byName.get(name);
  if (!found) throw new Error(`${value} points at no variable`);
  if (seen.includes(name)) throw new Error(`${name} points at itself`);
  return resolve(found[mode], mode, [...seen, name]);
};

const hex = (value: string) => {
  const digits = value.replace("#", "").toLowerCase();
  if (!/^([0-9a-f]{6}|[0-9a-f]{8})$/.test(digits)) throw new Error(`${value} is not a hex colour`);
  return digits.length === 6 ? `${digits}ff` : digits;
};

const swiftName = (name: string) =>
  name
    .split(/[/-]/)
    .map((part, index) => (index === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join("");

const colours = variables.filter((v) => v.collection === "Theme" && v.type === "COLOR");

const tokens = [
  "#if os(iOS)",
  "import SwiftUI",
  "",
  "public enum Tokens {",
  ...colours.map((v) => `    public static let ${swiftName(v.name)} = Color(light: 0x${hex(resolve(v.light, "light"))}, dark: 0x${hex(resolve(v.dark, "dark"))})`),
  "}",
  "#endif",
  "",
].join("\n");

const component = (digits: string) => ({
  "color-space": "srgb",
  components: {
    red: `0x${digits.slice(0, 2).toUpperCase()}`,
    green: `0x${digits.slice(2, 4).toUpperCase()}`,
    blue: `0x${digits.slice(4, 6).toUpperCase()}`,
    alpha: (parseInt(digits.slice(6, 8), 16) / 255).toFixed(3),
  },
});
const accent = byName.get(ACCENT)!;
const accentJson = `${JSON.stringify(
  {
    colors: [
      { color: component(hex(resolve(accent.light, "light"))), idiom: "universal" },
      { appearances: [{ appearance: "luminosity", value: "dark" }], color: component(hex(resolve(accent.dark, "dark"))), idiom: "universal" },
    ],
    info: { author: "xcode", version: 1 },
  },
  null,
  2,
)}\n`;

const outputs: Array<[string, string]> = [
  [tokensFile, tokens],
  [accentFile, accentJson],
];

if (process.argv.includes("--check")) {
  const stale = outputs.filter(([file, body]) => {
    try {
      return readFileSync(file, "utf8") !== body;
    } catch {
      return true;
    }
  });
  if (stale.length) {
    console.error("The iOS app's colours are out of date with variables.tsv. Run node scripts/iosTokens.ts.");
    process.exit(1);
  }
} else {
  for (const [file, body] of outputs) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
}
