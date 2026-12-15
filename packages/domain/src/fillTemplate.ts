const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const fillTemplate = (template: string, values: Readonly<Record<string, string>>, [open, close]: readonly [string, string] = ["<", ">"]): string => {
  const names = Object.keys(values);
  if (names.length === 0) return template;
  const placeholder = new RegExp(`${escaped(open)}(${names.map(escaped).join("|")})${escaped(close)}`, "g");
  return template.replace(placeholder, (_, name: string) => values[name]!);
};
