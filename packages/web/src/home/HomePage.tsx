import { UnframedError, type ArtifactImage } from "@unframed/contracts";
import {
  addFolder,
  ANNOTATION_SWATCHES,
  countLabel,
  HOME_FOLDERS_KEY,
  looseProjects,
  moveProject,
  NO_HOME_FOLDERS,
  projectSlug,
  projectsIn,
  readHomeFolders,
  UNTITLED_FOLDER,
  updateFolder,
  updatedLabel,
  type HomeFolders,
  type KitPreset,
} from "@unframed/domain";
import { ChevronLeft } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent } from "react";
import { Button } from "~/components/ui/button";
import { fileUrl, previewUrl } from "../canvas/assetStore.ts";
import { PROJECTS_CHANGED } from "../chrome/tabEvents.ts";
import { useActivation, useEngine } from "../context.ts";
import { useTabState } from "../project/activation.ts";
import { showError } from "../toasts.tsx";
import { FolderDot, FolderVisual, HomeCard, PolaroidVisual, type CardDrop, type HomeImage } from "./cards.tsx";
import { NewProjectMenu } from "./NewProjectMenu.tsx";
import { RenameToolbar } from "./RenameToolbar.tsx";
import { closeHome } from "./state.ts";
import { WindowedGrid } from "./WindowedGrid.tsx";

const PREVIEW = 512;
const UNTITLED_PROJECT = "Untitled project";

const messageOf = (error: unknown) => (error instanceof UnframedError || error instanceof Error ? error.message : String(error));

type Editing = { readonly kind: "project"; readonly id: string } | { readonly kind: "folder"; readonly id: string; readonly colour: string | undefined };

export const HomePage = () => {
  const engine = useEngine();
  const activation = useActivation();
  const { active } = useTabState(activation);
  const [projects, setProjects] = useState<ReadonlyArray<string>>();
  const [images, setImages] = useState<ReadonlyMap<string, ReadonlyArray<ArtifactImage>>>(() => new Map());
  const [folders, setFolders] = useState<HomeFolders>(NO_HOME_FOLDERS);
  const [openFolder, setOpenFolder] = useState<string>();
  const [editing, setEditing] = useState<Editing>();
  const [dragged, setDragged] = useState<string>();
  const [dropOn, setDropOn] = useState<string>();
  const latestFolders = useRef(folders);
  latestFolders.current = folders;
  const root = useRef<HTMLDivElement>(null);

  const refresh = async (): Promise<ReadonlyArray<string>> => {
    const { projects: listed } = await engine.call("projects.list");
    const answers = await Promise.all(
      listed.map((project) =>
        engine.call("artifact.images", { project, originalNames: false }).then(
          (answer) => [project, answer.images] as const,
          () => [project, []] as const,
        ),
      ),
    );
    setImages(new Map(answers));
    setProjects(listed);
    return listed;
  };

  useEffect(() => {
    root.current?.focus();
    refresh().catch((error: unknown) => showError(`Could not list your projects: ${messageOf(error)}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const changed = () => void refresh().catch((error: unknown) => showError(`Could not list your projects: ${messageOf(error)}`));
    window.addEventListener(PROJECTS_CHANGED, changed);
    return () => window.removeEventListener(PROJECTS_CHANGED, changed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => engine.subscribe("preferences.subscribe", { keys: [HOME_FOLDERS_KEY] }, ({ value }) => setFolders(readHomeFolders(value))), [engine]);

  const save = (next: HomeFolders) => {
    latestFolders.current = next;
    setFolders(next);
    engine.call("preferences.set", { key: HOME_FOLDERS_KEY, value: next }).catch((error: unknown) => showError(`Could not save your folders: ${messageOf(error)}`));
  };

  const latestAt = (project: string) => images.get(project)?.[0]?.at ?? 0;
  const recent = (list: ReadonlyArray<string>) => [...list].sort((a, b) => latestAt(b) - latestAt(a) || a.localeCompare(b));
  const all = projects ?? [];
  const folder = folders.folders.find((each) => each.id === openFolder);
  const shown = folder === undefined ? recent(looseProjects(folders, all)) : recent(projectsIn(folders, folder.id, all));

  const openProject = (project: string) => {
    closeHome();
    void activation.activate(project);
  };

  const enterFolder = (id: string) => {
    setEditing(undefined);
    setOpenFolder(id);
    root.current?.scrollTo({ top: 0 });
  };

  const renameProject = async (from: string, to: string) => {
    setEditing(undefined);
    const slug = projectSlug(to);
    if (slug === "" || slug === from) return;
    try {
      if (from === active) await activation.settle();
      const renamed = await engine.call("projects.rename", { name: from, to });
      activation.renameTab(from, renamed.name);
      setImages((current) => {
        const next = new Map(current);
        const moved = next.get(from);
        next.delete(from);
        if (moved !== undefined) next.set(renamed.name, moved);
        return next;
      });
      setProjects((current) => (current ?? []).map((project) => (project === from ? renamed.name : project)));
      if (from === active) await activation.activate(renamed.name);
    } catch (error) {
      showError(messageOf(error));
    }
  };

  const createProject = async (kit: KitPreset | undefined) => {
    try {
      const { projects: listed } = await engine.call("projects.list");
      let name = UNTITLED_PROJECT;
      for (let count = 2; listed.includes(projectSlug(name)); count++) name = `${UNTITLED_PROJECT} ${count}`;
      const start =
        kit === undefined
          ? {}
          : {
              kit: {
                presetId: kit.id,
                revision: kit.revision,
                definition: { name: kit.kit.name, modes: kit.kit.modes, tokens: kit.kit.tokens, ...(kit.kit.guidance === undefined ? {} : { guidance: kit.kit.guidance }) },
              },
            };
      const slug = projectSlug(name);
      await engine.call("projects.create", { name, ...start }).catch((error: unknown) => {
        if (!(error instanceof UnframedError && error.message.startsWith(`Created "${slug}"`))) throw error;
        showError(error.message);
      });
      if (folder !== undefined) save(moveProject(latestFolders.current, slug, folder.id));
      await refresh();
      setEditing({ kind: "project", id: slug });
    } catch (error) {
      showError(`Could not create the project: ${messageOf(error)}`);
    }
  };

  const createFolder = () => {
    const id = crypto.randomUUID();
    const colour = ANNOTATION_SWATCHES[(folders.folders.length + 2) % ANNOTATION_SWATCHES.length]!.hex;
    save(addFolder(latestFolders.current, { id, name: UNTITLED_FOLDER, color: colour }));
    setEditing({ kind: "folder", id, colour });
  };

  const dropInto = (target: string | undefined, key: string): CardDrop => ({
    onDragOver: (event: DragEvent<HTMLDivElement>) => {
      if (dragged === undefined) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setDropOn(key);
    },
    onDragLeave: (event: DragEvent<HTMLDivElement>) => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      setDropOn((current) => (current === key ? undefined : current));
    },
    onDrop: (event: DragEvent<HTMLDivElement>) => {
      if (dragged === undefined) return;
      event.preventDefault();
      save(moveProject(latestFolders.current, dragged, target));
      setDragged(undefined);
      setDropOn(undefined);
    },
  });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || editing !== undefined) return;
    if (folder !== undefined) setOpenFolder(undefined);
    else if (active !== undefined) closeHome();
  };

  const thumbs = (project: string, count: number): HomeImage[] =>
    (images.get(project) ?? []).slice(0, count).map((image) => ({ preview: previewUrl(project, image.file, PREVIEW), full: fileUrl(project, image.file) }));
  const papersOf = (id: string) =>
    recent(projectsIn(folders, id, all))
      .flatMap((project) => thumbs(project, 1))
      .slice(0, 4);

  const count =
    folder === undefined
      ? `${countLabel(folders.folders.length, "folder", "folders")} · ${countLabel(shown.length, "project", "projects")}`
      : countLabel(shown.length, "project", "projects");

  const folderList = folder === undefined ? folders.folders : [];

  const folderCard = (each: (typeof folderList)[number], style?: CSSProperties) => {
    const members = projectsIn(folders, each.id, all).length;
    const isEditing = editing?.kind === "folder" && editing.id === each.id;
    const original = editing?.kind === "folder" ? editing.colour : undefined;
    return (
      <HomeCard
        key={each.id}
        kind="folder"
        style={style}
        name={each.id}
        title={each.name}
        dot={<FolderDot color={each.color} />}
        chip={countLabel(members, "project", "projects")}
        editing={isEditing}
        dropping={dropOn === each.id}
        visual={(hover) => <FolderVisual papers={papersOf(each.id)} seed={each.id} hover={hover} />}
        onOpen={() => enterFolder(each.id)}
        onEdit={() => setEditing(isEditing ? undefined : { kind: "folder", id: each.id, colour: each.color })}
        drop={dropInto(each.id, each.id)}
        toolbar={
          isEditing ? (
            <RenameToolbar
              key={each.id}
              label="Folder"
              initial={each.name}
              hint={countLabel(members, "project", "projects")}
              colour={{ value: each.color }}
              onColour={(next) => save(updateFolder(latestFolders.current, each.id, { color: next }))}
              onCommit={(name) => {
                setEditing(undefined);
                save(updateFolder(latestFolders.current, each.id, { name }));
              }}
              onCancel={() => {
                setEditing(undefined);
                if (each.color !== original) save(updateFolder(latestFolders.current, each.id, { color: original ?? null }));
              }}
            />
          ) : undefined
        }
      />
    );
  };

  const projectCard = (project: string, style?: CSSProperties) => {
    const isEditing = editing?.kind === "project" && editing.id === project;
    const pictures = images.get(project)?.length ?? 0;
    return (
      <HomeCard
        key={project}
        kind="project"
        style={style}
        name={project}
        title={project}
        chip={countLabel(pictures, "image", "images")}
        sub={updatedLabel(images.get(project)?.[0]?.at, Date.now())}
        editing={isEditing}
        visual={(hover) => <PolaroidVisual images={thumbs(project, 3)} seed={project} hover={hover} />}
        onOpen={() => openProject(project)}
        onEdit={() => setEditing(isEditing ? undefined : { kind: "project", id: project })}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", project);
          setEditing(undefined);
          setDragged(project);
        }}
        onDragEnd={() => {
          setDragged(undefined);
          setDropOn(undefined);
        }}
        toolbar={
          isEditing ? (
            <RenameToolbar
              key={project}
              label="Project"
              initial={project}
              hint={countLabel(pictures, "image", "images")}
              onCommit={(name) => void renameProject(project, name)}
              onCancel={() => setEditing(undefined)}
            />
          ) : undefined
        }
      />
    );
  };

  const cardAt = (index: number, style?: CSSProperties) =>
    index < folderList.length ? folderCard(folderList[index]!, style) : projectCard(shown[index - folderList.length]!, style);
  const total = folderList.length + shown.length;
  const projectIndex = (project: string) => {
    const at = shown.indexOf(project);
    return at < 0 ? -1 : folderList.length + at;
  };
  const held = [
    editing === undefined ? -1 : editing.kind === "folder" ? folderList.findIndex((each) => each.id === editing.id) : projectIndex(editing.id),
    dragged === undefined ? -1 : projectIndex(dragged),
  ].filter((index) => index >= 0);

  const back = dropInto(undefined, "back");

  return (
    <div
      ref={root}
      tabIndex={-1}
      data-testid="home"
      className="absolute inset-x-0 top-(--top-bar-height) bottom-0 z-[640] overflow-auto bg-(--home-surface) [overflow-anchor:none] px-14 pt-10 pb-20 outline-none"
      onKeyDown={onKeyDown}
    >
      <div className="mx-auto mb-9 flex max-w-(--home-max-width) items-end gap-3">
        {folder !== undefined && (
          <div {...back} className="self-center">
            <Button variant="secondary" size="icon-sm" aria-label="Back to Projects" onClick={() => setOpenFolder(undefined)}>
              <ChevronLeft aria-hidden />
            </Button>
          </div>
        )}
        <h1 className="m-0 flex min-w-0 items-center gap-3 text-3xl leading-none font-semibold tracking-tight text-(--home-title)">
          {folder !== undefined && <FolderDot color={folder.color} className="size-3.5 border-3" />}
          <span title={folder?.name} className="-my-1 truncate py-1">
            {folder?.name ?? "Projects"}
          </span>
        </h1>
        <span data-testid="home-count" className="shrink-0 pb-0.5 text-sm text-(--home-count)">
          {projects === undefined ? "" : count}
        </span>
        <span className="flex-1" />
        {folder === undefined && (
          <Button variant="secondary" size="sm" onClick={createFolder}>
            New folder
          </Button>
        )}
        <NewProjectMenu onCreate={(kit) => void createProject(kit)} />
      </div>
      <WindowedGrid
        key={openFolder ?? ""}
        count={total}
        render={cardAt}
        pinned={held}
        scroller={root}
        className="mx-auto grid max-w-(--home-max-width) grid-cols-2 gap-x-10 gap-y-12 md:grid-cols-3 lg:grid-cols-4"
      >
        {projects !== undefined && total === 0 && (
          <p className="col-span-full m-0 py-20 text-center text-sm text-(--home-empty)">
            {folder === undefined ? "No projects yet. Press New project to start one." : "This folder is empty. Drag a project onto it from Projects, or press New project."}
          </p>
        )}
      </WindowedGrid>
    </div>
  );
};
