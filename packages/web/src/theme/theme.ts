export type Theme = "light" | "dark";
export type ThemeChoice = "system" | Theme;

export const THEME_KEY = "app.theme";
export const THEME_CHOICES: ReadonlyArray<{ readonly value: ThemeChoice; readonly label: string }> = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export const themeChoiceOf = (value: unknown): ThemeChoice => (value === "light" || value === "dark" ? value : "system");

const DARK_QUERY = "(prefers-color-scheme: dark)";
const CACHE_KEY = "unframed.theme";

const readCache = (): ThemeChoice => {
  try {
    return themeChoiceOf(localStorage.getItem(CACHE_KEY));
  } catch {
    return "system";
  }
};

const writeCache = (choice: ThemeChoice) => {
  try {
    localStorage.setItem(CACHE_KEY, choice);
  } catch {
    return;
  }
};

const hexOf = (token: string): string => {
  const probe = document.createElement("span");
  probe.style.color = `var(${token})`;
  probe.hidden = true;
  document.documentElement.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  const context = new OffscreenCanvas(1, 1).getContext("2d");
  if (!context) return color;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  return `#${[...context.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
};

let choice: ThemeChoice = readCache();
let shown: Theme | undefined;
const listeners = new Set<(theme: Theme) => void>();

const systemTheme = (): Theme => (window.matchMedia(DARK_QUERY).matches ? "dark" : "light");

const apply = () => {
  const theme = choice === "system" ? systemTheme() : choice;
  const root = document.documentElement;
  root.setAttribute("data-unframed-theme", theme);
  root.style.setProperty("--unframed-text-secondary", hexOf("--text-muted"));
  document.body.style.backgroundColor = hexOf("--surface-background");
  if (theme === shown) return;
  shown = theme;
  for (const listener of listeners) listener(theme);
};

export const followTheme = (): (() => void) => {
  const query = window.matchMedia(DARK_QUERY);
  apply();
  query.addEventListener("change", apply);
  return () => query.removeEventListener("change", apply);
};

export const themeChoice = (): ThemeChoice => choice;

export const setThemeChoice = (next: ThemeChoice) => {
  writeCache(next);
  if (next === choice) return;
  choice = next;
  apply();
};

export const shownTheme = (): Theme => shown ?? (choice === "system" ? systemTheme() : choice);

export const onThemeShown = (listener: (theme: Theme) => void): (() => void) => {
  listeners.add(listener);
  listener(shownTheme());
  return () => listeners.delete(listener);
};
