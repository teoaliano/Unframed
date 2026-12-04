import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "./buildWeb.ts";

type Variable = { collection: string; name: string; type: string; light: string; dark: string };

const source = join(repoRoot, "packages/web/src/theme/variables.tsv");
const target = join(repoRoot, "apps/ios/Sources/UnframedUI/Design/Tokens.swift");

const SCALES = ["radius/", "spacing/", "font-size/", "opacity/"];
const COMPONENTS = [
  "button/default/",
  "button/secondary/",
  "button/outline/",
  "button/ghost/",
  "button/destructive/",
  "button/destructive-outline/",
  "badge/",
  "banner/",
  "composer/",
  "chat-list/row/",
  "plan-card/",
  "message-action/send/",
  "message-action/stop/",
  "tabs/tab/",
  "attachment/",
];
const SKIP = /(hover|pressed|glass|ring|focus|dragging|shadow)/;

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

const swiftName = (name: string) =>
  name
    .split(/[/-]/)
    .map((part, index) => (index === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join("")
    .replace(/[^A-Za-z0-9_]/g, "_");

const rgba = (hex: string) => {
  const digits = hex.replace("#", "").toLowerCase();
  if (!/^([0-9a-f]{6}|[0-9a-f]{8})$/.test(digits)) throw new Error(`${hex} is not a hex colour`);
  return `0x${digits.length === 6 ? `${digits}ff` : digits}`;
};

const wanted = (v: Variable) => {
  if (v.collection === "Theme") return v.type === "COLOR";
  if (v.collection === "Tokens") return v.type === "FLOAT" && SCALES.some((s) => v.name.startsWith(s));
  if (v.collection === "Components") return v.type === "COLOR" && COMPONENTS.some((c) => v.name.startsWith(c)) && !SKIP.test(v.name);
  return false;
};

const line = (v: Variable) => {
  const light = resolve(v.light, "light");
  const dark = resolve(v.dark, "dark");
  if (v.type === "COLOR") return `    public static let ${swiftName(v.name)} = Color(light: ${rgba(light)}, dark: ${rgba(dark)})`;
  if (light !== dark) throw new Error(`${v.name} differs between light and dark`);
  if (v.name.startsWith("opacity/")) return `    public static let ${swiftName(v.name)}: Double = ${Number(light) / 100}`;
  return `    public static let ${swiftName(v.name)}: CGFloat = ${Number(light) >= 9999 ? 9999 : Number(light)}`;
};

const body = [
  "#if os(iOS)",
  "import SwiftUI",
  "",
  "public enum Tokens {",
  ...variables.filter(wanted).map(line),
  "}",
  "#endif",
  "",
].join("\n");

if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8") !== body) {
    console.error("apps/ios Tokens.swift is out of date with variables.tsv. Run node scripts/iosTokens.ts.");
    process.exit(1);
  }
} else {
  writeFileSync(target, body);
}
