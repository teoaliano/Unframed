export const HOME_FOLDERS_KEY = "home.folders";

export interface HomeFolder {
  readonly id: string;
  readonly name: string;
  readonly color?: string;
}

export interface HomeFolders {
  readonly folders: ReadonlyArray<HomeFolder>;
  readonly members: Readonly<Record<string, string>>;
}

export const NO_HOME_FOLDERS: HomeFolders = { folders: [], members: {} };

export const FOLDER_COLOUR = /^#[0-9a-f]{6}$/i;

export const UNTITLED_FOLDER = "Untitled folder";

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const folderOf = (value: unknown): HomeFolder | undefined => {
  const raw = record(value);
  if (raw === undefined || typeof raw.id !== "string" || raw.id === "" || typeof raw.name !== "string") return undefined;
  const name = raw.name.trim() === "" ? UNTITLED_FOLDER : raw.name;
  return typeof raw.color === "string" && FOLDER_COLOUR.test(raw.color) ? { id: raw.id, name, color: raw.color.toLowerCase() } : { id: raw.id, name };
};

export const readHomeFolders = (value: unknown): HomeFolders => {
  const raw = record(value);
  if (raw === undefined) return NO_HOME_FOLDERS;
  const folders: HomeFolder[] = [];
  for (const each of Array.isArray(raw.folders) ? raw.folders : []) {
    const folder = folderOf(each);
    if (folder !== undefined && !folders.some((known) => known.id === folder.id)) folders.push(folder);
  }
  const ids = new Set(folders.map((folder) => folder.id));
  const members = Object.fromEntries(Object.entries(record(raw.members) ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string" && ids.has(entry[1])));
  return { folders, members };
};

export const addFolder = (state: HomeFolders, folder: HomeFolder): HomeFolders => ({ ...state, folders: [folder, ...state.folders] });

export const updateFolder = (state: HomeFolders, id: string, change: { readonly name?: string; readonly color?: string | null }): HomeFolders => ({
  ...state,
  folders: state.folders.map((folder) => {
    if (folder.id !== id) return folder;
    const name = change.name === undefined || change.name.trim() === "" ? folder.name : change.name.trim();
    if (change.color === undefined) return { ...folder, name };
    if (change.color === null || !FOLDER_COLOUR.test(change.color)) return { id: folder.id, name };
    return { ...folder, name, color: change.color.toLowerCase() };
  }),
});

const folderOfProject = (state: HomeFolders, project: string): string | undefined => (Object.hasOwn(state.members, project) ? state.members[project] : undefined);

const withMember = (state: HomeFolders, drop: ReadonlyArray<string>, add: { readonly project: string; readonly folder: string } | undefined): HomeFolders => ({
  ...state,
  members: Object.fromEntries([...Object.entries(state.members).filter(([project]) => !drop.includes(project)), ...(add === undefined ? [] : [[add.project, add.folder] as const])]),
});

export const moveProject = (state: HomeFolders, project: string, folder: string | undefined): HomeFolders => {
  const target = folder !== undefined && state.folders.some((each) => each.id === folder) ? folder : undefined;
  if (folderOfProject(state, project) === target) return state;
  return withMember(state, [project], target === undefined ? undefined : { project, folder: target });
};

export const renameMember = (state: HomeFolders, from: string, to: string): HomeFolders => {
  const folder = folderOfProject(state, from);
  if (folder === undefined || from === to) return state;
  return withMember(state, [from, to], { project: to, folder });
};

export const forgetMember = (state: HomeFolders, project: string): HomeFolders => moveProject(state, project, undefined);

export const projectsIn = (state: HomeFolders, folder: string, projects: ReadonlyArray<string>): string[] => projects.filter((project) => folderOfProject(state, project) === folder);

export const looseProjects = (state: HomeFolders, projects: ReadonlyArray<string>): string[] => projects.filter((project) => folderOfProject(state, project) === undefined);

const COUNT = new Intl.NumberFormat("en");

export const countLabel = (count: number, one: string, many: string): string => `${COUNT.format(count)} ${count === 1 ? one : many}`;

const SINCE: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 31_536_000],
  ["month", 2_592_000],
  ["week", 604_800],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
];

const RELATIVE = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

export const updatedLabel = (at: number | undefined, now: number): string | undefined => {
  if (at === undefined || at <= 0) return undefined;
  const ago = (now - at) / 1000;
  for (const [unit, size] of SINCE) if (ago >= size) return RELATIVE.format(-Math.round(ago / size), unit);
  return "Just now";
};
